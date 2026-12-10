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

    public static int returns(int x) {
        if (x == 17) return x + 1;
        return 3 - x;
    }

    public static int merge(int x, int y) {
        int value;
        if (x < y) value = x + 3;
        else value = y - 2;
        return value * 5;
    }

    public static int override(int x, int y) {
        if (x != 0) y = 80 / y;
        return y + 7;
    }

    public static int loop(int x) {
        while (x > 0) x--;
        return x;
    }

    public static int zeroEq(int x) { return x == 0 ? 13 : -11; }
    public static int zeroNe(int x) { return x != 0 ? 13 : -11; }
    public static int zeroLt(int x) { return x < 0 ? 13 : -11; }
    public static int zeroGe(int x) { return x >= 0 ? 13 : -11; }
    public static int zeroGt(int x) { return x > 0 ? 13 : -11; }
    public static int zeroLe(int x) { return x <= 0 ? 13 : -11; }

    public static int pairEq(int x, int y) { return x == y ? 13 : -11; }
    public static int pairNe(int x, int y) { return x != y ? 13 : -11; }
    public static int pairLt(int x, int y) { return x < y ? 13 : -11; }
    public static int pairGe(int x, int y) { return x >= y ? 13 : -11; }
    public static int pairGt(int x, int y) { return x > y ? 13 : -11; }
    public static int pairLe(int x, int y) { return x <= y ? 13 : -11; }

    public static int handler(int x) {
        try { return 90 / x; }
        catch (ArithmeticException error) { return 0; }
    }
}
