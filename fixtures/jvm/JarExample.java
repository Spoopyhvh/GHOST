package example;

public class JarExample {
    public static int adjust(int n) { return n + 1; }

    public static int divideOrDefault(int numerator, int denominator) {
        if (denominator == 0) return -1;
        return numerator / denominator;
    }

    public static class Other {
        public static int adjust(int n) { return n * 2; }
    }
}
