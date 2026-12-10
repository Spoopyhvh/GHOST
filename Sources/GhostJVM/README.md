# GhostJVM

GhostJVM reads individual Java class files as data. It supports class-file versions 52.0 (Java 8) and 61.0 (Java 17). It reads the constant pool, class and member descriptors, method bytecode, line mappings, local variable debug records, exception ranges, and instruction-level control flow. The entry point `analyzeJVM(Uint8Array)` returns JSON-compatible values. Instruction offsets and branch targets are method-relative, while `fileOffset` locates the original byte in the class file.

When a field has a `ConstantValue` attribute, `constantValue` records its constant-pool index, kind, and literal. Longs use decimal strings, floats and doubles retain their hexadecimal bit patterns, and String literals use the constant pool's 256-code-unit preview limit. The attribute is initialization metadata for static fields and can also appear on instance fields. [JVM class-file specification §4.7.2](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-4.html#jvms-4.7.2)

All parsing happens inside bounded byte readers. GhostJVM limits input to 2 MiB, with separate budgets for constants, members, descriptor text, nested attributes, instruction count, branch targets, and graph edges. Graph edges decoded from instruction operands are marked `decoded`. Exception handler edges are marked `possible` because the reader does not evaluate instruction exceptions or handler precedence. A graph that exhausts the edge budget reports partial status.

GhostJVM performs structural inspection. An analyzed class can still fail the JVM verifier. Stack maps, bootstrap method interpretation, dynamic dispatch, bytecode lifting and reconstruction, JAR archives, class loading, and JVM execution are outside the subsystem's current coverage. Input class files pass only through the byte reader. The Node.js production module does not launch Java.

Run `node tests/jvm.mjs` to compare the checked-in compiler fixtures against independent `javap` output. Set `GHOST_JDK17` to an installed JDK 17 directory containing `bin/javac` and `bin/javap` to compile the self-authored fixtures again for both class-file versions. The live cases include code with over 256 local slots to check wide instruction operands. The fixtures are never run.

Format references are the Java Virtual Machine Specification [class-file format](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-4.html) and [instruction set](https://docs.oracle.com/javase/specs/jvms/se17/html/jvms-6.html).
