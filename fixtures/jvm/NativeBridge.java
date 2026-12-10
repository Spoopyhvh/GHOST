public final class NativeBridge {
    public static native int read(int value);
    public static native int read(long value);
    public static int readInt(int value) { return read(value); }
    public static int readLong(long value) { return read(value); }
}
