import java.util.*;
import java.util.function.*;

// Every test method takes two ints and returns a value or throws. The lifter
// test rebuilds this class from recovered bodies and compares each outcome.
public class ObjectLab {
    static final int LIMIT = 40;
    static int calls;
    static StringBuilder trace = new StringBuilder();
    int count;
    long total = 3L;
    boolean ready;
    char mark = 'q';
    byte small;
    short middle = -7;
    String name;
    ObjectLab next;
    int[] cells = {4, 5, 6};

    public ObjectLab() { this("lab"); }
    public ObjectLab(String name) { this.name = name; count = name.length(); }

    static int hit(int value) { calls++; trace.append(value).append(';'); return value; }
    static boolean ask(String tag, boolean answer) { trace.append(tag).append(answer); return answer; }
    static String kind(Object o) { return "object"; }
    static String kind(String s) { return "string"; }
    static String kind(int i) { return "int"; }
    static String kind(char c) { return "char"; }
    static String kind(long l) { return "long"; }
    static int sum(int... values) { int s = 0; for (int v : values) s += v; return s; }
    int bump() { return ++count; }
    ObjectLab link(ObjectLab other) { next = other; return this; }
    private long hidden(long x) { return x * total; }
    public String toString() { return name + ":" + count + (next == null ? "" : ">" + next); }

    public static String testFields(int a, int b) {
        ObjectLab x = new ObjectLab();
        x.count += a; x.total *= b; x.ready = a > b; x.small = (byte) a; x.middle += (short) b; x.mark++;
        return x.count + "," + x.total + "," + x.ready + "," + x.small + "," + x.middle + "," + x.mark;
    }
    public static int testOrder(int a, int b) { return hit(a) - hit(b) * hit(3) + (hit(4) << (hit(b) & 3)); }
    public static int testPending(int a, int b) { int i = a; return i + i++ * ++i - (i = b) + i--  + i; }
    public static String testNested(int a, int b) {
        return new ObjectLab("n" + a).link(new ObjectLab(b > 0 ? "p" : "m").link(null)).toString();
    }
    public static long testLongs(int a, int b) {
        long x = (long) a * b, y = x >>> 3 ^ ~x << 2;
        if (x > y) y -= 9_000_000_000L; else if (x == y) return -1L;
        return y % (b == 0 ? 7L : b) + (x < 5 ? 1 : 0);
    }
    public static String testFloats(int a, int b) {
        double d = a / (double) b, e = Math.sqrt(a); float f = (float) a / b;
        String s = "";
        if (d < e) s += "lt"; if (d > e) s += "gt"; if (d <= e) s += "le"; if (d >= e) s += "ge";
        if (d == e) s += "eq"; if (d != e) s += "ne"; if (!(d < e)) s += "nlt"; if (!(f >= 0.1f)) s += "nge";
        return s + d + f + (int) e + (long) f + -d + 1e-300 + 3.4028235E38f + 0.1f;
    }
    public static boolean testLogic(int a, int b) {
        boolean x = ask("x", a > 0) && ask("y", b > 0) || ask("z", a == b);
        boolean y = !(ask("p", a < 5) || ask("q", b < 5)) ^ x;
        return x & y | !y;
    }
    public static String testTernary(int a, int b) {
        String s = a > b ? a > 10 ? "big" : "mid" : b > 10 ? null : "low";
        Object o = a > 0 ? (Object) Integer.valueOf(a) : "neg";
        char c = a > 3 ? 'x' : 'y';
        return s + o + c + (a > 3 ? 'x' : b) + (s == null) + kind(a > 0 ? "s" : null);
    }
    public static int testLoops(int a, int b) {
        int n = 0;
        outer:
        for (int i = 0; i < (a & 15); i++) {
            for (int j = b & 7; ; j++) {
                if (j > 9) continue outer;
                if (i * j == 21) break outer;
                if ((i + j) % 3 == 0) continue;
                n += i * j;
            }
        }
        int k = a & 31;
        do { n ^= k; k -= 3; } while (k > 0);
        while (n > 1000) n /= 3;
        return n;
    }
    public static String testSwitch(int a, int b) {
        String s = "";
        for (int i = 0; i < 4; i++) {
            switch ((a + i) & 7) {
                case 0: s += "zero"; break;
                case 1: s += "one";
                case 2: s += "two"; continue;
                case 5: if (b > 3) break; s += "five"; break;
                case 6: return s + "six";
                default: s += "d";
            }
            s += "|";
        }
        switch (b) { case -17: return s + "A"; case 1000: case 32: return s + "B"; }
        return s;
    }
    public static int testStringSwitch(int a, int b) {
        String key = a > b ? "Aa" : a == b ? "BB" : "other";
        switch (key) { case "Aa": return 1; case "BB": return 2; default: return key.length(); }
    }
    public static String testArrays(int a, int b) {
        int[] xs = {a, b, a ^ b}; long[][] grid = new long[2][3]; String[] names = {"p", null}; boolean[] flags = new boolean[2];
        char[] cs = "hey".toCharArray(); byte[] bs = {1, (byte) a};
        xs[1] += xs[0]++; grid[1][2] = xs[1]; grid[a & 1][b & 1] -= 4; names[1] = names[0] + xs.length; flags[a & 1] = b > 2;
        cs[1]++; bs[0] ^= bs[1];
        String[][] deep = new String[2][];
        return Arrays.toString(xs) + Arrays.deepToString(grid) + names[1] + flags[1] + new String(cs) + bs[0] + deep.length + cs.length;
    }
    public static int testBounds(int a, int b) { int[] xs = new int[hit(4)]; xs[hit(a)] = hit(b) / hit(a - 1); return xs[a]; }
    public static String testOverloads(int a, int b) {
        char c = (char) (65 + (a & 7)); Object o = "text"; long wide = b;
        StringBuilder sb = new StringBuilder();
        sb.append(c).append((int) c).append(o).append((Object) "raw").append(wide).append((char) 9).append(a > b);
        return kind(c) + kind((int) c) + kind(o) + kind((Object) "x") + kind("x") + kind(wide) + kind((long) a) + sb;
    }
    public static String testCollections(int a, int b) {
        Map<String, List<Integer>> m = new TreeMap<>();
        for (int i = 0; i < 6; i++) m.computeIfAbsent(i % 2 == 0 ? "e" : "o", k -> new ArrayList<>()).add(i * a + b);
        int t = 0;
        for (Map.Entry<String, List<Integer>> e : m.entrySet()) for (int v : e.getValue()) t += v;
        List<Integer> l = m.get("e"); l.remove((Object) b); l.remove(0);
        return m + " " + t;
    }
    public static String testLambdas(int a, int b) {
        int base = a * 2; String tag = "t" + b;
        IntBinaryOperator op = (x, y) -> x * base - y; Function<String, Integer> len = String::length;
        Supplier<ObjectLab> make = ObjectLab::new; UnaryOperator<String> join = tag::concat;
        Runnable r = () -> hit(base); r.run();
        return op.applyAsInt(a, b) + "," + len.apply(tag) + "," + make.get() + "," + join.apply("!");
    }
    public static Object testBoxes(int a, int b) { Integer x = a; Long y = (long) b; return x.equals(b) ? y : (Object) (x + y); }
    public static String testStrings(int a, int b) {
        String s = "q\"\\\n\t\u0001\u00e9\ud83d\ude00\u2028'"; char c = '\''; s += c; s += 1 + a; s += 'a' + b; s += null;
        return "" + a + b + s + (a + b) + '\\' + 1.0f;
    }
    public static int testThrow(int a, int b) {
        if (a > b) throw new IllegalStateException("bad" + a);
        if (a == 0) throw null;
        ObjectLab x = b > 20 ? null : new ObjectLab();
        return x.bump() + x.bump() + x.count++ + x.count;
    }
    public static int testNarrow(int a, int b) {
        byte x = (byte) a; short y = (short) (a * b); char z = (char) b; x += b; y >>>= 2; z -= 1; x++;
        boolean f = false; for (int i = 0; i < 3; i++) if (i == (a & 3)) f = !f;
        return x + y * z + (f ? 1 : 0) + (x > y ? x : z);
    }
    public static Object testMerge(int a, int b) {
        Object o; if (a > 5) o = "s"; else if (b > 5) o = new int[]{b}; else o = 4L;
        CharSequence q = a > 0 ? "abc" : new StringBuilder("de"); 
        if (o instanceof String && ((String) o).length() == 1) return o.hashCode() + q.length();
        return o instanceof int[] ? ((int[]) o)[0] : o;
    }
    public static int testRecursion(int a, int b) { a &= 15; return a < 2 ? a : testRecursion(a - 1, b) + testRecursion(a - 2, b) + sum(a, b, 1) + sum(); }
    public static long testPrivate(int a, int b) { ObjectLab x = new ObjectLab(); long before = x.hidden(a), after = x.hidden(b); x.next = x; return before - after + x.next.next.cells[a & 3]; }
    public static int testReuse(int a, int b) {
        int r = 0;
        { String s = "x" + a; r += s.length(); } { double d = b * 1.5; r += (int) d; } { long[] q = {a, b}; r += q.length; }
        for (int i = 0; i < 3; i++) { String t = i == 1 ? null : "y"; if (t == null) continue; r += t.length() + i; }
        return r;
    }
    public static int testShortCircuitLoop(int a, int b) {
        int i = 0, n = 0; int[] xs = {a, b, 3, 0, 5};
        while (i < xs.length && xs[i] != 0 && (xs[i] > 0 || n < 2)) { n += xs[i] > 9 ? 9 : xs[i]; i++; }
        return n * 10 + i;
    }
    public static int testDiscard(int a, int b) { hit(a); new ObjectLab(); "x".length(); int unused = a / b; Object o = new ObjectLab[]{null}[0]; return calls; }
    public static int testFinalLimit(int a, int b) { int[] c = {0}; c[0] = c[0] + a; int x, y; x = y = c[0]-- + LIMIT; return x * y - c[0] - -a - (-(-b)); }
    public static int testGuardedLoops(int a, int b) {
        int n = 0;
        if (a > 0) while (b > n) { n += a; if (n > 50) break; }
        if (a > 2 || b > 2) do { n++; } while (n < 9 && n != b);
        for (; ; ) { if (n-- < 0 || ask("g", n % 5 == 0)) return n; if (n > 90) n = 7; }
    }
    public static boolean testMixedLogic(int a, int b) {
        boolean p = a > b, q = (a & 1) == 0, r = !p;
        int[] xs = {a}; long w = a;
        if ((p || q) && (r || b < 9) || !(q && r) && w * b > 40L) return !(p & q | r) || xs[0] == b;
        return p ? q : r && (a < b ? q : ask("m", r));
    }
    public static String testPendingBranches(int a, int b) {
        return hit(a) + (a > b ? hit(b) : hit(2)) + kind(a == b ? "e" : null) + (hit(5) > a && hit(6) < b) + (a > 0 ? new ObjectLab("k" + hit(b)) : null);
    }
    public static int testLoopTernary(int a, int b) {
        int n = 0, i = a & 7;
        while (true) { n += i > 3 ? i % 2 == 0 ? hit(i) : b & 3 : -1; if (--i < 0) return n; if (i == b) { i = 0; continue; } n ^= i; }
    }
    public static String testNestedSwitch(int a, int b) {
        StringBuilder s = new StringBuilder();
        loop: for (int i = 0; i < 5; i++) switch (a + i & 3) {
            case 0: switch (b & 1) { case 0: continue loop; case 1: s.append('x'); break; } s.append('y'); break;
            case 1: while (true) { s.append(i); if (i > 2) break loop; break; }
            case 3: s.append(i == 2 ? "two" : "z");
        }
        return s.toString();
    }
}
