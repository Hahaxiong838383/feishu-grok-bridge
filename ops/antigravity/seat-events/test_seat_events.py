import asyncio
import base64
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import seat_events as bridge
from websockets.asyncio.client import unix_connect
from websockets.asyncio.server import serve, unix_serve
from websockets.exceptions import ConnectionClosed, InvalidStatus


class SeatEventsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.first_frame = bridge.READY
        self.sent = asyncio.Queue()
        self.native_connected = asyncio.Event()
        self.shutdown = asyncio.Event()
        address = await self.enterAsyncContext(serve(
            self.native, "127.0.0.1", 0, subprotocols=[bridge.PROTOCOL]
        ))
        port = address.sockets[0].getsockname()[1]
        port_patch = patch.object(bridge, "NATIVE_PORT", port)
        port_patch.start()
        self.addCleanup(port_patch.stop)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.sock = str(Path(directory.name) / "events.sock")
        await self.enterAsyncContext(unix_serve(
            bridge.serve_client, self.sock, origins=[bridge.ORIGIN],
            subprotocols=[bridge.PROTOCOL],
        ))

    async def native(self, ws):
        self.native_connected.set()
        await ws.send(self.first_frame)
        await ws.send("business event fixture")
        async def read():
            async for frame in ws:
                self.sent.put_nowait(frame)
        tasks = [asyncio.create_task(read()), asyncio.create_task(self.shutdown.wait())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    def client(self, *, expiry=None, origin=bridge.ORIGIN, path=bridge.PATH, assertion=True):
        payload = json.dumps({"exp": int(time.time()+60) if expiry is None else expiry}).encode()
        enc = base64.urlsafe_b64encode(payload).decode().rstrip("=")
        headers = {"X-H-Assertion": "fixture."+enc+".fixture"} if assertion else {}
        return unix_connect(self.sock, uri="ws://"+bridge.AUTHORITY+path, origin=origin,
                            subprotocols=[bridge.PROTOCOL], additional_headers=headers)

    async def test_only_native_ready_crosses(self):
        async with self.client() as ws:
            self.assertEqual(await asyncio.wait_for(ws.recv(), 2), bridge.READY)
            await ws.send("subscribe fixture")
            with self.assertRaises(TimeoutError):
                await asyncio.wait_for(ws.recv(), 0.15)
            self.assertTrue(self.sent.empty())
            self.shutdown.set()
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 2)

    async def test_native_must_supply_exact_ready(self):
        self.first_frame = "unexpected first event"
        async with self.client() as ws:
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 2)

    async def test_origin_path_and_assertion_required(self):
        with self.assertRaises(InvalidStatus):
            async with self.client(origin="https://example.invalid"):
                self.fail("foreign origin accepted")
        for options in ({"assertion": False}, {"expiry": 1}, {"path": "/other"}):
            async with self.client(**options) as ws:
                with self.assertRaises(ConnectionClosed):
                    await asyncio.wait_for(ws.recv(), 2)
        self.assertFalse(self.native_connected.is_set())

    async def test_expiry_ends_live_connection(self):
        async with self.client(expiry=int(time.time())+2) as ws:
            self.assertEqual(await asyncio.wait_for(ws.recv(), 1), bridge.READY)
            with self.assertRaises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 3)


if __name__ == "__main__":
    unittest.main()
