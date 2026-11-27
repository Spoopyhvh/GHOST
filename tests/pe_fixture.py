"""Create the two-instruction, single-section PE used by reader oracles."""
import struct


def synthetic_pe(wide):
    image = bytearray(1024)
    image[:2] = b"MZ"
    struct.pack_into("<I", image, 60, 128)
    image[128:132] = b"PE\0\0"
    optional = 152
    optional_size = 240 if wide else 224
    struct.pack_into("<HH", image, 132, 0x8664 if wide else 0x14c, 1)
    struct.pack_into("<H", image, 148, optional_size)
    struct.pack_into("<H", image, optional, 0x20b if wide else 0x10b)
    struct.pack_into("<I", image, optional + 16, 0x1000)
    if wide:
        struct.pack_into("<Q", image, optional + 24, 0x140000000)
    else:
        struct.pack_into("<I", image, optional + 28, 0x400000)
    section = optional + optional_size
    image[section:section + 5] = b".text"
    struct.pack_into("<IIII", image, section + 8, 2, 0x1000, 2, 512)
    struct.pack_into("<I", image, section + 36, 0x60000020)
    image[512:514] = bytes.fromhex("90 c3")
    return bytes(image)
