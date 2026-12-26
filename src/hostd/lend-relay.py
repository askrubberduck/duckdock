# The relay. argv: 'all', or 'bare' without iptables yet: only the ports 80 and 443 then; the seconds between two pings.
# A name gets an address of 198.18.0.0/15, a range that is nobody's, once the source finds the name. Each address is
# local, so a connection to any reaches the relay. The commands share its network but not its rights: no root there.
# The source sends the ports that listen on its own localhost. The environment's own server on one goes first; the
# relay looks for it from 127.0.0.2, which its rules leave alone.
import asyncio, ipaddress, json, os, socket, struct, subprocess, sys
BARE, PING = sys.argv[1] == 'bare', float(sys.argv[2])
OPEN, DATA, FIN, RESET, ACK, PINGS = 1, 2, 3, 4, 5, 6
CHUNK, WINDOW, PORT = 32 << 10, 4 << 20, 12345
loop = out = None
streams, ids, heard, turn = {}, 0, 0, None
class Stream:
    def __init__(s, id):
        s.id, s.credit, s.room, s.r, s.cut = id, WINDOW, asyncio.Event(), asyncio.StreamReader(), False
        streams[id] = s
def frame(id, kind, b=b''): out.write(struct.pack('>IBI', id, kind, len(b)) + b)
async def send(s, b):
    for i in range(0, len(b), CHUNK):
        c = b[i:i + CHUNK]
        while c:
            while not s.credit and not s.cut: s.room.clear(); await s.room.wait()
            if s.cut: raise OSError('cut')
            n = min(len(c), s.credit); s.credit -= n
            async with turn:
                frame(s.id, DATA, c[:n]); await out.drain()
            c = c[n:]
def kill(s, tell=True):
    if s.cut: return
    s.cut = True; streams.pop(s.id, None); s.room.set(); s.r.set_exception(OSError('cut'))
    if tell: frame(s.id, RESET)
async def ask(host, port):
    global ids
    ids += 2; s = Stream(ids); frame(s.id, OPEN); h = host.encode()[:255]
    try:
        await send(s, struct.pack('>HB', port, len(h)) + h)
        if await s.r.readexactly(1) != b'\0': raise OSError('refused')
        return s
    except BaseException: kill(s); raise
def take(id, kind, b):
    s = streams.get(id)
    if kind == OPEN: asyncio.ensure_future(ports(Stream(id)))
    elif not s: pass
    elif kind == DATA: s.r.feed_data(b)
    elif kind == FIN: s.r.feed_eof()
    elif kind == RESET: kill(s, False)
    elif kind == ACK: s.credit += struct.unpack('>I', b)[0]; s.room.set()
async def main_in(r):
    global heard
    while True:
        id, kind, n = struct.unpack('>IBI', await r.readexactly(9))
        b = await r.readexactly(n) if n else b''
        heard = loop.time(); take(id, kind, b)
async def beat():
    while loop.time() - heard < 3 * PING: frame(0, PINGS); await asyncio.sleep(PING)

def rules(text, *a): subprocess.run(['iptables-restore', *a], input=text.encode(), check=True, stdout=2)
TO = f'-j DNAT --to-destination 127.0.0.1:{PORT}'
async def ports(s):
    l = [int(p) for p in json.loads(await s.r.read(-1))]; frame(s.id, FIN); streams.pop(s.id, None)
    if not BARE: rules('*nat\n:DUCKDOCK - [0:0]\n' + ''.join(f'-A DUCKDOCK -p tcp --dport {p} {TO}\n' for p in l) + 'COMMIT\n', '--noflush')

names, ips, BASE = {}, {}, int(ipaddress.ip_address('198.18.0.1'))
asked = {}
async def known(n):
    s = await asyncio.wait_for(ask(n, 0), 20); kill(s)
async def address(n):
    if n not in ips: # A and AAAA come at once: one ask, one address
        if n not in asked: asked[n] = asyncio.ensure_future(known(n)); asked[n].add_done_callback(lambda _: asked.pop(n, None))
        await asyncio.shield(asked[n])
    if n not in ips:
        a = str(ipaddress.ip_address(BASE + len(ips) % 131000)); ips[n] = a; names[a] = n
    return ips[n]
class Dns(asyncio.DatagramProtocol):
    def connection_made(s, t): s.t = t
    def datagram_received(s, d, addr): asyncio.ensure_future(s.answer(d, addr))
    async def answer(s, d, addr):
        try:
            i, l = 12, []
            while d[i]: l.append(d[i + 1:i + 1 + d[i]].decode()); i += d[i] + 1
            q, ok, code = d[12:i + 5], struct.unpack('>H', d[i + 1:i + 3])[0] == 1, 0
            try: a = await address('.'.join(l).lower())
            except Exception: ok, code = False, 3
            r = d[:2] + bytes([0x81, 0x80 | code]) + struct.pack('>HHHH', 1, int(ok), 0, 0) + q
            if ok: r += b'\xc0\x0c' + struct.pack('>HHIH', 1, 1, 5, 4) + socket.inet_aton(a)
            s.t.sendto(r, addr)
        except (IndexError, ValueError, struct.error): pass

async def up(r, s):
    while b := await r.read(65536): await send(s, b)
    frame(s.id, FIN)
async def down(s, w):
    while b := await s.r.read(65536):
        w.write(b); await w.drain(); frame(s.id, ACK, struct.pack('>I', len(b)))
    w.write_eof()
async def pump(r, w):
    while b := await r.read(65536): w.write(b); await w.drain()
    w.write_eof()
async def both(*l):
    l = [asyncio.ensure_future(x) for x in l]
    try: await asyncio.gather(*l)
    finally:
        for x in l: x.cancel()
async def conn(r, w):
    s = far = None; x = w.get_extra_info('socket')
    try:
        if BARE: ip, port = x.getsockname()
        else: o = x.getsockopt(0, 80, 16); port, ip = struct.unpack('>H', o[2:4])[0], socket.inet_ntoa(o[4:8])
        if ip.startswith('127.') and port == PORT: ip = 'localhost' # its own
        elif ip.startswith('127.'):
            try: far = await asyncio.open_connection(ip, port, local_addr=('127.0.0.2', 0))
            except OSError: ip = 'localhost'
        if far: await both(pump(r, far[1]), pump(far[0], w))
        else:
            s = await ask(names.get(ip, ip), port); await both(up(r, s), down(s, w)); streams.pop(s.id, None)
        w.close()
    except Exception: # a reset, never an end: the command must not take a part for the whole
        try: x.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
        except OSError: pass
        w.transport.abort()
        if s: kill(s)
    if far: far[1].close()
async def bound(f):
    for i in range(50):
        try: return await f()
        except OSError:
            if i == 49: raise
            await asyncio.sleep(.1)
async def main():
    global loop, out, heard, turn
    loop, turn = asyncio.get_running_loop(), asyncio.Lock(); heard = loop.time()
    r = asyncio.StreamReader(limit=1 << 20)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(r), sys.stdin.buffer)
    t, p = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout.buffer)
    out = asyncio.StreamWriter(t, p, None, loop)
    subprocess.run(['ip', 'route', 'replace', 'local', 'default', 'dev', 'lo'], check=True, stdout=2)
    with open('/etc/hosts', 'r+') as f: # IPv4 alone goes to the source: localhost is no ::1
        l = [x for x in f if not x.startswith(('::', 'f'))]; f.seek(0); f.writelines(l); f.truncate()
    await bound(lambda: loop.create_datagram_endpoint(Dns, ('127.0.0.1', 53)))
    if BARE:
        for p in 80, 443: await bound(lambda: asyncio.start_server(conn, '0.0.0.0', p))
    else:
        await bound(lambda: asyncio.start_server(conn, '127.0.0.1', PORT, backlog=1024))
        rules('*nat\n:DUCKDOCK - [0:0]\n-A OUTPUT -s 127.0.0.2 -j RETURN\n-A OUTPUT -p tcp -d 127.0.0.1 -j DUCKDOCK\n'
              f'-A OUTPUT -p tcp ! -d 127.0.0.0/8 {TO}\nCOMMIT\n')
    out.write(b'ok\n')
    await asyncio.wait([asyncio.ensure_future(main_in(r)), asyncio.ensure_future(beat())], return_when=asyncio.FIRST_COMPLETED)
    os._exit(0)
asyncio.run(main())
