"""Stock count database tests. Needs a scratch Postgres with stock_count_stub.sql and the migration applied.
   SC_DSN="host=/tmp/pgsc port=5499 user=pg dbname=sc" python3 supabase/tests/stock_count_test.py"""
import os, json, uuid, datetime as dt, psycopg
db = psycopg.connect(os.environ.get('SC_DSN', 'host=/tmp/pgsc port=5499 user=pg dbname=sc'), autocommit=True)
ADMIN, DESK, OTHER = [f'00000000-0000-0000-0000-00000000000{i}' for i in (1, 2, 3)]
def q(sql, *a):
    cur = db.execute(sql, a)
    return cur.fetchone()[0] if cur.description else None
def as_user(u): q("select set_config('t.uid', %s, false)", u or '')
def J(x): return json.dumps(x)
now = lambda: dt.datetime.now(dt.timezone.utc).isoformat()
fails = []
def check(name, got, want):
    if got != want: fails.append(name); print('FAIL', name, 'got', got, 'want', want)
def raises(name, sql, *a):
    try: q(sql, *a); fails.append(name); print('FAIL', name, 'did not raise')
    except psycopg.Error: pass

as_user(ADMIN)
EV = q("select sc_event_create('T', 'rehearsal')")
q("update sc_events set login_mode='names', overlap_rule='flag' where id=%s", EV)
code = q("select code from sc_events where id=%s", EV)
site71 = q("select id from sc_sites where event_id=%s and code='71'", EV)
q("select sc_event_save(%s, %s::jsonb)", EV, J({'device_approval': False}))
BAYS = 0
def bay():
    global BAYS; BAYS += 1
    return q("select sc_bay_save(%s::jsonb)", J({'site': site71, 'name': f'T{BAYS:02d}'}))

class Dev:
    def __init__(s, *people):
        r = q("select sc_join(%s,%s,%s)", code, str(uuid.uuid4()), list(people))
        s.token, s.people = r['token'], list(people)
    def send(s, *evs):
        for e in evs: e.setdefault('uid', str(uuid.uuid4())); e.setdefault('at', now()); e.setdefault('people', s.people)
        return q("select sc_sync(%s, %s::jsonb)", s.token, J(list(evs)))
    def entry(s, b, n, item, qty, mode='help', **kw):
        eid = str(uuid.uuid4()); s.send({'type': 'entry', 'id': eid, 'bay_id': b, 'n': n, 'key': item, 'qty': qty, 'mode': mode, **kw}); return eid
    def submit(s, b, n, mode='help'): s.send({'type': 'submit', 'bay_id': b, 'n': n, 'mode': mode})
    def count(s, b, n, items, mode='help'):
        for k, v in items.items(): s.entry(b, n, k, v, mode)
        s.submit(b, n, mode)
    def state(s): return q("select sc_state(%s)", s.token)
    def bay(s, b): return next(x for x in s.state()['bays'] if x['id'] == b)

A, B, C, D = Dev('Ann'), Dev('Bob'), Dev('Cal'), Dev('Dee')
def line(b, item='1001'): return db.execute("select status, final from sc_lines where bay_id=%s and key=%s", (b, item)).fetchone()
def run(vals):
    b = bay()
    for i, v in enumerate(vals):
        d = [A, B, C, D][i]
        if v is None: d.entry(b, i + 1, '1002', 1)   # this count did not list 1001
        else: d.entry(b, i + 1, '1001', v, not_here=(v == 0 and i > 0))
        d.submit(b, i + 1)
    s, f = line(b)
    return s, None if f is None else float(f)

# The settlement table from the spec
for vals, want in [([10, 10], ('done', 10)), ([10, 12], ('recount', None)), ([10, 12, 12], ('done', 12)), ([10, 12, 10], ('done', 10)),
                   ([10, 12, 11], ('recount', None)), ([10, 12, 11, 11], ('done', 11)), ([10, 12, 11, 13], ('supervisor', None)),
                   ([0, 0], ('done', 0)), ([10, 0], ('recount', None)), ([None, 5], ('recount', None)), ([None, 5, 5], ('done', 5))]:
    check(f'table {vals}', run(vals), want)
b = bay(); A.entry(b, 1, '1001', 4); A.entry(b, 1, '1001', 6); A.submit(b, 1); B.count(b, 2, {'1001': 10}); check('piles add', line(b)[0], 'done')
b = bay(); A.count(b, 1, {'1001': 10}); check('one count is open', line(b)[0], 'open'); check('ready for count 2', q("select _sc_bay_status(%s)", b), 'ready')

# Override, recount request, voided and late entries
b = bay(); A.count(b, 1, {'1001': 10}); B.count(b, 2, {'1001': 12})
lid = q("select id from sc_lines where bay_id=%s", b)
as_user(DESK); raises('desk cannot override', "select sc_override(%s, 11, 'x')", lid)
as_user(ADMIN); raises('override needs reason', "select sc_override(%s, 11, '')", lid)
q("select sc_override(%s, 11, 'checked')", lid); check('override', line(b), ('done', 11)); C.count(b, 3, {'1001': 12}); check('override stays', line(b), ('done', 11))
q("select sc_override(%s, null, null)", lid); check('override cleared', line(b), ('done', 12))
for first, second, want in [(10, None, ('done', 10)), (7, None, ('recount', None)), (7, 7, ('done', 7))]:
    b = bay(); A.count(b, 1, {'1001': 10}); B.count(b, 2, {'1001': 10}); lid = q("select id from sc_lines where bay_id=%s", b)
    q("select sc_recount(%s)", [lid]); check('recount asked', line(b)[0], 'recount'); check('next n', q("select _sc_next_n(%s)", b), 3)
    C.count(b, 3, {'1001': first})
    if second is not None: D.count(b, 4, {'1001': second})
    check(f'recount {first},{second}', line(b), want)
b = bay(); A.count(b, 1, {'1001': 10}); e = B.entry(b, 2, '1001', 3); B.entry(b, 2, '1001', 10); B.send({'type': 'void', 'entry_id': e}); B.submit(b, 2); check('void', line(b), ('done', 10))
b = bay(); A.count(b, 1, {'1001': 10}); B.count(b, 2, {'1001': 12}); B.entry(b, 2, '1001', -0 or 0); 
C.entry(b, 1, '1001', 2, mode='help'); check('late accepted + resettled', float(q("select sum(qty) from sc_entries e join sc_rounds r on r.id=e.round_id where r.bay_id=%s and n=1", b)), 12.0)
check('late settles', line(b), ('done', 12)); check('late flagged', q("select bool_or(late) from sc_entries e join sc_rounds r on r.id=e.round_id where r.bay_id=%s and n=1", b), True)

# Idempotent sync
b = bay(); ev = {'type': 'entry', 'id': str(uuid.uuid4()), 'bay_id': b, 'n': 1, 'key': '1001', 'qty': 5, 'uid': str(uuid.uuid4())}
A.send(dict(ev)); A.send(dict(ev)); check('idempotent', float(q("select sum(qty) from sc_entries e join sc_rounds r on r.id=e.round_id where r.bay_id=%s", b)), 5.0)
# A bad action is kept, not lost and not retried
n0 = q("select count(*) from sc_rejects"); r = A.send({'type': 'entry', 'id': str(uuid.uuid4()), 'bay_id': b, 'n': 1, 'key': 'nope', 'qty': 1})
check('reject acked', len(r['done']), 1); check('reject kept', q("select count(*) from sc_rejects") - n0, 1)

# Two tablets start the same bay without seeing each other: held, never added silently
b = bay(); A.entry(b, 1, '1001', 10, mode='fresh'); B.entry(b, 1, '1001', 9, mode='fresh'); A.submit(b, 1, 'fresh'); B.submit(b, 1, 'fresh')
rid = q("select id from sc_rounds where bay_id=%s and n=1", b); bdev = q("select device_id from sc_entries where round_id=%s and held limit 1", rid)
as_user(DESK); st = q("select sc_desk_state(%s)", EV); check('desk sees collision', len([h for h in st['held'] if h['bay'] == b]), 1)
check('held not counted', line(b)[0], 'open')
q("select sc_resolve_held(%s,%s,'separate')", rid, bdev); check('separate becomes count 2', line(b), ('recount', None))
b = bay(); A.entry(b, 1, '1001', 4, mode='fresh'); B.entry(b, 1, '1001', 6, mode='fresh'); rid = q("select id from sc_rounds where bay_id=%s", b)
q("select sc_resolve_held(%s,%s,'add')", rid, q("select device_id from sc_entries where round_id=%s and held", rid)); A.submit(b, 1); C.count(b, 2, {'1001': 10}); check('add together', line(b), ('done', 10))
# Helping adds up; leaving and carrying on works
b = bay(); A.entry(b, 1, '1001', 4, mode='fresh'); check('other sees who is counting', B.bay(b)['active'], ['Ann'])
B.entry(b, 1, '1001', 6, mode='help'); check('helpers see each other', sorted(float(e['qty']) for e in B.bay(b)['entries']), [4.0, 6.0])
A.send({'type': 'leave', 'bay_id': b, 'n': 1}); B.send({'type': 'leave', 'bay_id': b, 'n': 1}); C.entry(b, 1, '1002', 2, mode='help'); C.submit(b, 1)
D.count(b, 2, {'1001': 10, '1002': 2}); check('carry on', (line(b)[0], line(b, '1002')[0]), ('done', 'done'))

# Counters never receive another count's quantity, book stock or cost
b = bay(); A.count(b, 1, {'1001': 7777, '1002': 8888})
v = B.bay(b); s = json.dumps(B.state()) + json.dumps(q("select sc_catalog(%s)", B.token))
check('count 2 lists items', sorted(x['item'] for x in v['list']), ['1001', '1002']); check('no qty leak', '7777' in s or '8888' in s, False)
check('no cost/book keys', any(k in s for k in ('avg_cost', 'cost', '"book"', '"final"', 'on_hand')), False)
B.entry(b, 2, '1001', 7000); B.entry(b, 2, '1002', 8888); B.submit(b, 2)
v = C.bay(b); check('count 3 only disputed', [x['item'] for x in v['list']], ['1001']); check('flagged as recount', v['recount'], True)
check('no qty leak 3', any(t in json.dumps(C.state()) for t in ('7777', '7000', '8888')), False)

# Unknown item matched to an item already in the bay: added within each count
b = bay(); u = str(uuid.uuid4())
for d, n in ((A, 1), (B, 2)):
    if n == 1: d.send({'type': 'unknown', 'unknown_id': u, 'bay_id': b, 'label': 'mystery cup'})
    d.entry(b, n, '1001', 4); d.entry(b, n, 'U:' + u, 6); d.submit(b, n)
q("select sc_unknown_resolve(%s,'match','1001')", u); check('unknown merged', line(b), ('done', 10))
check('alias saved', q("select inventory_id from sc_aliases where label_text='mystery cup'"), '1001')
# Wrong item accepted settles without another count
b = bay(); A.count(b, 1, {'1001': 5})
B.entry(b, 2, '1001', 0, not_here=True); B.entry(b, 2, '1002', 5)
rp = str(uuid.uuid4()); B.send({'type': 'wrong', 'id': rp, 'bay_id': b, 'n': 2, 'from_key': '1001', 'to_inventory_id': '1002', 'to_key': '1002'}); B.submit(b, 2)
q("select sc_report_resolve(%s, true)", rp); check('wrong item accepted', (line(b, '1002'), line(b)[0]), (('done', 5), 'void'))
# Rename mid-count loses nothing
b = bay(); A.entry(b, 1, '1001', 3, mode='fresh'); q("select sc_bay_save(%s::jsonb)", J({'id': b, 'name': 'Renamed'})); A.submit(b, 1); B.count(b, 2, {'1001': 3}); check('rename', line(b), ('done', 3))

# A paper site: enter, mismatch, recount, close
as_user(ADMIN)
ash = q("select id from sc_sites where event_id=%s and code='ASHENHIEM'", EV); allbay = q("select id from sc_bays where site_id=%s", ash)
q("select sc_paper_save(%s,'1003',1,40,'P One')", allbay); q("select sc_paper_save(%s,'1003',2,41,'P Two')", allbay)
check('paper waits until finished', line(allbay, '1003')[0], 'open')
q("select sc_submit_round(%s,1)", allbay); q("select sc_submit_round(%s,2)", allbay); check('paper mismatch', line(allbay, '1003')[0], 'recount')
raises('cannot close with recount', "select sc_site_close(%s, true)", ash)
q("select sc_paper_save(%s,'1003',3,41,'P One')", allbay); q("select sc_submit_round(%s,3)", allbay); check('paper settled', line(allbay, '1003'), ('done', 41))
q("select sc_site_close(%s, true)", ash); check('closed', q("select closed_at is not null from sc_sites where id=%s", ash), True)
raises('closed rejects paper', "select sc_paper_save(%s,'1003',4,1,'x')", allbay)
raises('reopen needs reason', "select sc_site_close(%s, false, '')", ash)

# Permissions
as_user(OTHER); raises('checker is not desk', "select sc_desk_state(%s)", EV)
as_user(DESK); check('stockcount not any-role', q("select dispatch_has_role()"), False); raises('desk cannot snapshot', "select sc_snapshot(%s)", EV)
as_user(OTHER); check('checker still any-role', q("select dispatch_has_role()"), True)
for fn in ('sc_desk_state(1)', 'sc_override(1,1,\'x\')', 'sc_paper_save(1,\'1001\',1,1,\'x\')'):
    raises('anon blocked ' + fn, "do $d$ begin set local role anon; perform " + fn + "; end $d$")
raises('anon reads no table', "do $d$ begin set local role anon; perform 1 from sc_items; end $d$")
check('wrong code', q("select sc_join('nope', %s, %s)", str(uuid.uuid4()), ['x'])['ok'], False)
# Bulk bays
as_user(DESK)
r = q("select sc_bays_add(%s, %s)", site71, ['X01', 'X02', 'X03', 'x01', '  ']); check('bulk add', (r['added'], r['skipped']), (3, 1))
ids = [x[0] for x in db.execute("select id from sc_bays where site_id=%s and name like 'X%%' order by name", (site71,)).fetchall()]
A.count(ids[0], 1, {'1001': 3}); B.send({'type': 'open', 'bay_id': ids[1], 'n': 1, 'mode': 'fresh'})
r = q("select sc_bays_remove(%s)", ids); check('bulk remove: counted closed, untouched deleted', (r['deleted'], r['closed']), (2, 1))
check('figures kept', q("select count(*) from sc_entries e join sc_rounds r on r.id=e.round_id where r.bay_id=%s", ids[0]), 1)
r = q("select sc_bays_add(%s, %s)", site71, ['X01']); check('re-adding restores', r['reopened'], 1)
raises('paper site takes no bays', "select sc_bays_add(%s, %s)", ash, ['Q1'])
as_user(OTHER); raises('not desk', "select sc_bays_add(%s, %s)", site71, ['Q1'])
raises('anon blocked bays', "do $d$ begin set local role anon; perform sc_bays_remove('{1}'); end $d$")
# Non-active item confirmation
as_user(DESK); q("select sc_item_check(%s,'1004')", EV); check('item confirmed', q("select sc_checked_items(%s)", EV), ['1004'])
as_user(OTHER); raises('not desk cannot confirm', "select sc_item_check(%s,'1004')", EV)
raises('anon cannot confirm', "do $d$ begin set local role anon; perform sc_item_check(1,'1004'); end $d$")
# Extra settings, large variance acceptance, deleting a rehearsal
as_user(DESK); SITE = q("select id from sc_sites where event_id=%s limit 1", EV)
q("select sc_var_accept(%s,'1004',5)", SITE); check('variance accepted', len(q("select sc_var_accepted(%s)", EV)), 1)
raises('desk cannot change options', "select sc_event_options(%s,'{\"idle_minutes\":5}')", EV)
raises('desk cannot delete', "select sc_event_delete(%s)", EV)
as_user(ADMIN); q("select sc_event_options(%s,'{\"idle_minutes\":5,\"var_value_limit\":1000}')", EV); check('options saved', q("select idle_minutes from sc_events where id=%s", EV), 5)
q("update sc_events set kind='live' where id=%s", EV); raises('live not deletable', "select sc_event_delete(%s)", EV)
q("update sc_events set kind='rehearsal' where id=%s", EV); q("select sc_event_delete(%s)", EV)
check('rehearsal gone with its data', q("select (select count(*) from sc_events where id=%s) + (select count(*) from sc_sites where event_id=%s) + (select count(*) from sc_devices where event_id=%s)", EV, EV, EV), 0)
raises('anon cannot delete', "do $d$ begin set local role anon; perform sc_event_delete(1); end $d$")
# Team PINs
as_user(ADMIN); E2 = q("select sc_event_create('P', 'rehearsal')"); code2 = q("select code from sc_events where id=%s", E2)
q("select sc_team_save(%s,%s)", E2, J({'lead':'Kyle D','partner':'Ann'}))
raises('one team per person', "select sc_team_save(%s,%s)", E2, J({'lead':'Zed','partner':'KYLE  D'}))
raises('lead and partner differ', "select sc_team_save(%s,%s)", E2, J({'lead':'Zed','partner':'zed'}))
TPIN = q("select pin from sc_teams where event_id=%s", E2)
check('names refused in pin mode', q("select sc_join(%s,%s,%s)", code2, str(uuid.uuid4()), ['x'])['mode'], 'pin')
r = q("select sc_join_pin(%s,%s,%s)", code2, str(uuid.uuid4()), TPIN); check('pin join', r['people'], ['Kyle D','Ann'])
check('no approval needed', q("select sc_state(%s)", r['token'])['device']['approved'], True)
check('tablet cannot rename itself', q("select sc_state(%s, %s)", r['token'], ['Mallory'])['device']['people'], ['Kyle D','Ann'])
for f_ in ('sc_desk_extra(%s)', 'sc_teams_copy(%s)'):
    raises('anon blocked '+f_, "do $d$ begin set local role anon; perform "+f_ % int(E2)+"; end $d$")
as_user(OTHER); raises('not desk cannot read PINs', "select sc_desk_extra(%s)", E2)
# Team warehouse
as_user(ADMIN)
for c_ in ('W1', 'W2'):
    q("select sc_site_save(%s,%s)", E2, J({'code':c_,'name':c_,'uses_bays':True}))
w1, w2 = (q("select id from sc_sites where event_id=%s and code=%s", E2, c_) for c_ in ('W1','W2'))
for w_, n_ in ((w1,'Rack 1'), (w2,'Rack 2')):
    q("select sc_bay_save(%s)", J({'site':w_,'name':n_}))
T = q("select id from sc_teams where event_id=%s", E2)
seen = lambda: sorted(b['name'] for b in q("select sc_state(%s)", r['token'])['bays'] if b['site'] in (w1, w2))
check('any warehouse sees both', seen(), ['Rack 1','Rack 2'])
q("select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','partner':'Ann','site':w2}))
st_ = q("select sc_state(%s)", r['token'])
check('only its warehouse', ([b['name'] for b in st_['bays']], [x['name'] for x in st_['sites']], st_['device']['warehouse']), (['Rack 2'], ['W2'], 'W2'))
q("select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','partner':'Ann'}))
check('save without warehouse keeps it', q("select site_id from sc_teams where id=%s", T), w2)
q("select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','partner':'Ann','supervisor':True}))
check('supervisor sees all', seen(), ['Rack 1','Rack 2'])
q("select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','partner':'Ann','supervisor':False}))
E3 = q("select sc_event_create('Q', 'rehearsal')"); q("select sc_site_save(%s,%s)", E3, J({'code':'W2','name':'W2','uses_bays':True}))
q("select sc_teams_copy(%s)", E3)
check('warehouse copied by code', q("select s.code from sc_teams t join sc_sites s on s.id=t.site_id and s.event_id=t.event_id where t.event_id=%s", E3), 'W2')
raises('warehouse of another count refused', "select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','site':q("select id from sc_sites where event_id=%s and code='W2'", E3)}))
q("select sc_team_save(%s,%s)", E2, J({'id':T,'lead':'Kyle D','partner':'Ann','site':''}))
check('back to any', seen(), ['Rack 1','Rack 2'])
print('FAILED: ' + str(len(fails)) if fails else 'ALL PASSED')
raise SystemExit(1 if fails else 0)
