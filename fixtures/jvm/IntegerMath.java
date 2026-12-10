public final class IntegerMath {
    public static int addOne(int x) { return x + 1; }

    public static int post(int x) {
        int old = x++;
        return old - x;
    }

    public static int assign(int x) {
        int before = x * 7;
        return before + (x = x - 9) + x;
    }

    public int last(long unused, double ignored, int x) { return x; }

    public static int bits(int x, int n) {
        return ((x << n) & (x >> n)) | (x ^ (x >>> n));
    }

    public static int signed(int x, int y) { return -x * 100003 / y + x % y - 300; }

    public static int narrow(int x) { return (byte)x + (short)x - (char)x; }

    public static void discard(int x, int y) { int ignored = x / y; }

    public static int branch(int x) { return x < 0 ? -x : x; }

    public static int handler(int x) {
        try { return 90 / x; }
        catch (ArithmeticException error) { return 0; }
    }
}
