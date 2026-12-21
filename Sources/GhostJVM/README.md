# GhostJVM

GhostJVM reads individual Java class files as data. It supports non-preview class-file versions 45.0 through 65.0 (Java 1.1–21). Class files before Java 7 may contain `jsr` and `ret` subroutines. Those methods keep their instructions and get a conservative control-flow graph, without pseudocode. It reads the constant pool, class and member descriptors, method bytecode, line mappings, local variable debug records, exception ranges, and instruction-level control flow. The entry point `analyzeJVM(Uint8Array)` returns JSON-compatible values. Instruction offsets and branch targets are method-relative, while `fileOffset` locates the original byte in the class file.

When a field has a `ConstantValue` attribute, `constantValue` records its constant-pool index, kind, and literal. Longs use decimal strings, floats and doubles retain their hexadecimal bit patterns, and String literals use the constant pool's 256-code-unit preview limit. The attribute is initialization metadata for static fields and can also appear on instance fields. [JVM class-file specification §4.7.2](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-4.html#jvms-4.7.2)

All parsing happens inside bounded byte readers. GhostJVM limits input to 2 MiB, with separate budgets for constants, members, descriptor text, nested attributes, instruction count, branch targets, and graph edges. Graph edges decoded from instruction operands are marked `decoded`. Exception handler edges are marked `possible` because the reader does not evaluate instruction exceptions or handler precedence. A graph that exhausts the edge budget reports partial status.

GhostJVM performs structural inspection. An analyzed class can still fail the JVM verifier. Stack maps, bootstrap methods other than string concatenation and lambda creation, dynamic dispatch, class loading, and JVM execution are outside the subsystem's current coverage. Input class files pass only through the byte reader. The Node.js production module does not launch Java.

Run `node tests/jvm.mjs` to compare the checked-in compiler fixtures against independent `javap` output. Set `GHOST_JDK17` to an installed JDK 17 or 21 directory containing `bin/javac` and `bin/javap` to compile the fixtures from Java 8 up to the installed compiler’s release, through Java 21. The live cases include code with over 256 local slots to check wide instruction operands. The reader tests inspect those fixtures with `javap`.

Format references are the Java Virtual Machine Specification [class-file format](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-4.html) and [instruction set](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-6.html).

The `Record` class attribute supplies component names, erased types, descriptors, and file offsets in declaration order. Each component includes its generic JVM signature when recorded. An empty record has an empty component list. The desktop shows these declarations under **Record components**. For example, run `dist/GhostCLI fixtures/jvm/Reading.class jvm` and inspect `language.recordComponents`. [JVM class-file format and Record attribute](https://docs.oracle.com/javase/specs/jvms/se21/html/jvms-4.html#jvms-4.7.30)

## Integer method pseudocode

Select **Pseudocode** on a class or JAR method, or read `language.functions[].pseudocode` in CLI output. For example, the two `adjust(int)` methods in `fixtures/jvm/example.jar` show `arg0 + 1` and `arg0 * 2`. Parameter names follow declaration order starting at `arg0`, including in methods compiled without debug information.

The reader translates methods returning `int` or `void` that use integer constants, integer locals, increments, arithmetic, bitwise operations, shifts, and byte, char or short casts. Each emitted statement has its bytecode offset and its file offset within the class. Temporary variables preserve JVM evaluation order, including division before a later reassignment or discarded result.

A method with one forward integer comparison can produce `if`/`else` pseudocode. The comparison can use zero or a second integer. The two paths can return independently, or they can rejoin with a value for the next statement. For an example, open `divideOrDefault` in the sample JAR. It returns `-1` when the denominator is zero and divides on the other path. CLI and MCP report `structured` for these methods. Other methods go to the general lifter described below.

Run `node tests/jvm-pseudocode.mjs` for the integer pseudocode tests. With `GHOST_JDK17` set, the test also compiles the recovered Java bodies and compares their return values and exceptions with the original test methods.

## General method pseudocode

Methods that the integer reader declines go to a second lifter in `lift-method.mjs`. It covers object creation, calls, fields, arrays, every return type, loops, switches, short-circuit conditions, conditional values, string concatenation and lambdas. Parameters are `arg0` onward, locals are `l0` onward, and temporaries are `t0` onward.

Output is Java-like and shows erased types, so `List<String>` appears as `java.util.List`. Classes from `java.lang` and the current package use short names. Characters that Java names cannot contain appear as `\uXXXX` escapes. Casts mark merged reference types and calls where another visible overload could apply. Overloads declared only in classes outside the file are not known.

A method either gets complete pseudocode or a reason with no statements. The lifter declines exception handlers (including `finally` and `synchronized` blocks), subroutines, reads of unset locals, irreducible loops, and bootstrap methods other than string concatenation and lambda creation. Limits are 4,000 instructions and 800 blocks per method.

Values left on the operand stack are saved to a temporary before any statement that could change them, so calls and field reads keep their bytecode order. `lift-structure.mjs` rebuilds loops and branches from the dominator tree and falls back to labeled breaks where Java has no closer form.

`node tests/jvm-objects.mjs` checks the output. With `GHOST_JDK17` set, it compiles `fixtures/jvm/ObjectLab.java` for Java 8 and 17, recompiles the class from recovered code, and compares results, exceptions and side effects.

On four third-party libraries (Commons Logging 1.3.0, LibreOffice 24.2.7, PDFBox 1.8.16 and Bouncy Castle 1.77), pseudocode was available for 34,839 of 36,736 methods with code. That run measured availability. It did not test those libraries for equivalent behavior.

## JAR inspection

Open a `.jar` in the desktop app or run `dist/GhostCLI fixtures/jvm/example.jar`. The Classes tab lists physical class entries, including version-specific entries under `META-INF/versions/`. Select a class to see its methods, or search the sidebar for a class, method, or qualified name such as `example.JarExample.adjust`. Instructions show offsets in the uncompressed class member. JVM local-variable scopes and branch targets use method-relative offsets.

The JSON report assigns each archive entry a `classId` and each method a unique `id`. Use a method’s `classId` to resolve its constant-pool indices and find its fields or record components. In the Full MCP profile, `ghost_language_list_functions` accepts a `query`. `ghost_language_get_records` accepts a method’s `functionId` for instructions and an optional `classId` for archive records.

The reader inventories up to 32,768 ZIP entries in archives up to 32 MiB, and inspects stored or deflated class members in memory. Each class can occupy up to 2 MiB uncompressed. The total class decompression budget is 32 MiB and the retained class-detail budget is 20 MiB. Skipped or unreadable classes carry a reason in the inventory. Non-class resources and nested JARs are skipped. The reader preserves physical multi-release entries without selecting a runtime version, loading classes or verifying JAR signatures.
