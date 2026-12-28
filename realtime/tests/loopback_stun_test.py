import socket
import struct
import unittest

from loopback_stun import LoopbackStun, binding_reply


class StunTest(unittest.TestCase):
    request = bytes.fromhex("0001 0000 2112a442 0102030405060708090a0b0c")

    def test_binding_and_shutdown(self):
        with LoopbackStun() as server, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
            client.bind(("127.0.0.1", 0))
            client.settimeout(2)
            port = client.getsockname()[1]
            client.sendto(self.request, server.sock.getsockname())
            reply, _ = client.recvfrom(128)
            self.assertEqual(reply[:20], bytes.fromhex("0101 000c") + self.request[4:])
            self.assertEqual(reply[20:28], struct.pack(">HHHH", 32, 8, 1, port ^ 0x2112))
            self.assertEqual(reply[28:], bytes.fromhex("5e12a443"))
        self.assertFalse(server.thread.is_alive())
        self.assertEqual(server.sock.fileno(), -1)

    def test_ignore_unknown_or_nonlocal_packets(self):
        self.assertIsNone(binding_reply(self.request, ("192.0.2.1", 1234)))
        for packet in (b"", self.request[:-1], self.request + b"xxxx",
                       b"\x01\x01" + self.request[2:], self.request[:4] + bytes(16)):
            self.assertIsNone(binding_reply(packet, ("127.0.0.1", 1234)))


if __name__ == "__main__":
    unittest.main()
