public final class Scope {
    private static final long TAG = 0x1020304050607L;
    private static final double FACTOR = 1.75;
    private static final String LABEL = "Ghost\0\ud83d\udc7b";

    public static int dense(int value) {
        switch (value) {
            case 0: return 5;
            case 1: return 8;
            case 2: return 13;
            case 3: return 21;
            default: return -1;
        }
    }

    public static int sparse(int value) {
        switch (value) {
            case -900: return 1;
            case 3: return 2;
            case 8080: return 3;
            default: return 4;
        }
    }

    public static int guarded(int[] values, int index) {
        try {
            return 24 / values[index];
        } catch (ArithmeticException error) {
            return -1;
        } catch (IndexOutOfBoundsException error) {
            return -2;
        }
    }

    public static String formatted(int code) {
        return LABEL + (code * FACTOR) + TAG;
    }

    public static int[][] matrix(int columns, int rows) {
        return new int[columns][rows];
    }

    public static java.util.function.IntUnaryOperator incrementer(int delta) {
        return value -> delta + value;
    }
}
