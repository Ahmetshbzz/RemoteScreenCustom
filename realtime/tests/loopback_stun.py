"""IPv4 STUN Binding responder for isolated browser tests on the same Mac."""
import socket
import struct
import threading

COOKIE = 0x2112A442


def binding_reply(packet, peer):
    if len(packet) < 20:
        return None
    kind, size, cookie = struct.unpack_from(">HHI", packet)
    if kind != 1 or cookie != COOKIE or size % 4 or size != len(packet) - 20:
        return None
    address, port = peer
    # XOR-MAPPED-ADDRESS, IPv4. Only answer local binding requests.
    if address != "127.0.0.1":
        return None
    ip = int.from_bytes(socket.inet_aton(address), "big")
    return (struct.pack(">HH", 0x0101, 12) + packet[4:20] +
            struct.pack(">HHHHI", 0x0020, 8, 1, port ^ (COOKIE >> 16), ip ^ COOKIE))


class LoopbackStun:
    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.settimeout(0.2)
        self.url = f"stun:127.0.0.1:{self.sock.getsockname()[1]}"
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.serve, daemon=True)

    def serve(self):
        while not self.stopped.is_set():
            try:
                packet, peer = self.sock.recvfrom(65535)
            except socket.timeout:
                continue
            reply = binding_reply(packet, peer)
            if reply:
                self.sock.sendto(reply, peer)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.stopped.set()
        self.thread.join()
        self.sock.close()
