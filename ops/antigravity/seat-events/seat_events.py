"""Read-only Codeg connection liveness for the Rayman verification seat."""
import asyncio
import base64
import json
import os
from pathlib import Path
import socket
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().with_name("websockets-15.0.1-py3-none-any.whl")))
from websockets.asyncio.client import connect
from websockets.asyncio.server import unix_serve
from websockets.exceptions import ConnectionClosed, InvalidHandshake

AUTHORITY = "agy-seat-01.kidshub.cn:8443"
ORIGIN = "https://" + AUTHORITY
PATH = "/ws/events"
NATIVE_PORT = 3081
PROTOCOL = "codeg-events"
READY = '{"channel":"__ready__","payload":null}'

class FixedPeer(connect):
    def process_redirect(self, exc):
        return exc  # The seat assertion belongs to one local Codeg instance.

def connection_lifetime(assertion):
    # Codeg independently authenticates this JWT. Its exp can only shorten the
    # local cap; periodic reconnects must go back through the seat's OIDC gate.
    head, claims, sig = assertion.split(".")
    if not head or not sig or len(assertion) > 8192:
        return 0
    expiry = json.loads(base64.urlsafe_b64decode(claims + "=" * (-len(claims) % 4)))["exp"]
    if type(expiry) is not int or not 0 < expiry < 2**53:
        return 0
    return min(120, expiry - time.time())

async def discard_messages(connection):
    async for _ in connection:
        pass

async def serve_client(browser):
    req = browser.request
    if req.path != PATH or req.headers.get_all("Host") != [AUTHORITY] or req.headers.get_all("Sec-WebSocket-Protocol") != [PROTOCOL]:
        await browser.close(1008)
        return
    assertions = req.headers.get_all("X-H-Assertion")
    try:
        allowed = connection_lifetime(assertions[0]) if len(assertions) == 1 else 0
    except (ValueError, TypeError, KeyError, UnicodeError):
        allowed = 0
    if allowed <= 0:
        await browser.close(1008)
        return
    try:
        async with asyncio.timeout(allowed):
            async with FixedPeer("ws://" + AUTHORITY + PATH, host="127.0.0.1", port=NATIVE_PORT,
                                 proxy=None, origin=ORIGIN, subprotocols=[PROTOCOL],
                                 additional_headers={"X-H-Assertion": assertions[0]},
                                 compression=None, open_timeout=4, close_timeout=1,
                                 max_size=1024*1024, max_queue=4) as native:
                if native.subprotocol != PROTOCOL:
                    return
                first = await asyncio.wait_for(native.recv(), timeout=4)
                if first != READY:
                    return
                await browser.send(first)
                print("native_ready_forwarded", flush=True)
                # Keep the genuine native connection open. Neither direction
                # forwards application traffic after its initial ready frame.
                tasks = [asyncio.create_task(discard_messages(c)) for c in (native, browser)]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
    except (ConnectionClosed, InvalidHandshake, TimeoutError, OSError):
        await browser.close(1011)

async def main():
    if os.getenv("LISTEN_PID") != str(os.getpid()) or os.getenv("LISTEN_FDS") != "1":
        raise RuntimeError("one systemd listener required")
    listener = socket.socket(fileno=3)
    if listener.family != socket.AF_UNIX or not listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN):
        raise RuntimeError("a listening Unix socket is required")
    async with unix_serve(serve_client, sock=listener, origins=[ORIGIN], subprotocols=[PROTOCOL],
                          compression=None, max_size=8192, max_queue=4, open_timeout=4,
                          close_timeout=1, server_header=None) as server:
        await server.serve_forever()

if __name__ == "__main__":
    asyncio.run(main())
