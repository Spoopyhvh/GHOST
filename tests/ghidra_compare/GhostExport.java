// Writes every function's bounds, prototype and default decompiler text as JSON.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.pcode.*;
import ghidra.program.model.data.*;
import com.google.gson.*;
import java.io.*;
import java.util.*;
public class GhostExport extends GhidraScript {
  JsonObject type(DataType t) {
    JsonObject o = new JsonObject();
    o.addProperty("name", t.getDisplayName());
    DataType b = t; while (b instanceof TypeDef) b = ((TypeDef) b).getBaseDataType();
    o.addProperty("size", t.getLength());
    o.addProperty("kind", b instanceof Pointer ? "pointer" : b instanceof AbstractFloatDataType ? "float" : b instanceof Structure ? "struct"
      : Undefined.isUndefined(b) ? "undefined" : b instanceof AbstractIntegerDataType ? (((AbstractIntegerDataType) b).isSigned() ? "int" : "uint")
      : b instanceof VoidDataType ? "void" : b.getClass().getSimpleName());
    if (b instanceof Pointer && ((Pointer) b).getDataType() != null) o.addProperty("to", ((Pointer) b).getDataType().getDisplayName());
    return o;
  }
  public void run() throws Exception {
    DecompInterface d = new DecompInterface();
    DecompileOptions options = new DecompileOptions();
    options.grabFromProgram(currentProgram);
    d.setOptions(options); d.toggleCCode(true); d.toggleSyntaxTree(true); d.setSimplificationStyle("decompile");
    d.openProgram(currentProgram);
    JsonArray out = new JsonArray();
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      JsonObject o = new JsonObject();
      o.addProperty("address", "0x" + Long.toHexString(f.getEntryPoint().getOffset()));
      o.addProperty("name", f.getName()); o.addProperty("thunk", f.isThunk());
      o.addProperty("block", String.valueOf(currentProgram.getMemory().getBlock(f.getEntryPoint()).getName()));
      o.addProperty("bytes", f.getBody().getNumAddresses());
      if (!f.isThunk() || currentProgram.getMemory().getBlock(f.getEntryPoint()).getName().equals("__text")) {
        DecompileResults r = d.decompileFunction(f, options.getDefaultTimeout(), monitor);
        o.addProperty("completed", r.decompileCompleted());
        if (r.getErrorMessage() != null) o.addProperty("error", r.getErrorMessage());
        if (r.getDecompiledFunction() != null) {
          o.addProperty("c", r.getDecompiledFunction().getC());
          o.addProperty("signature", r.getDecompiledFunction().getSignature());
          FunctionPrototype p = r.getHighFunction().getFunctionPrototype();
          o.add("returns", type(p.getReturnType())); JsonArray a = new JsonArray();
          for (int i = 0; i < p.getNumParams(); i++) a.add(type(p.getParam(i).getDataType()));
          JsonArray g = new JsonArray();
          for (Iterator<HighSymbol> it = r.getHighFunction().getGlobalSymbolMap().getSymbols(); it.hasNext();) {
            HighSymbol h = it.next();
            if (h.getStorage() == null || h.getStorage().isBadStorage() || h.getStorage().getMinAddress() == null) continue;
            JsonObject t = type(h.getDataType());
            t.addProperty("symbol", h.getName()); t.addProperty("address", "0x" + Long.toHexString(h.getStorage().getMinAddress().getOffset()));
            g.add(t);
          }
          o.add("globals", g);
          o.add("params", a); o.addProperty("varargs", p.isVarArg());
        }
      }
      out.add(o);
    }
    JsonObject all = new JsonObject();
    all.addProperty("ghidra", ghidra.framework.Application.getApplicationVersion());
    all.addProperty("language", currentProgram.getLanguageID().toString()); all.addProperty("compiler", currentProgram.getCompilerSpec().getCompilerSpecID().toString());
    all.addProperty("loader", currentProgram.getExecutableFormat());
    all.addProperty("timeout", options.getDefaultTimeout());
    JsonArray data = new JsonArray();
    for (Symbol_ s : symbols()) data.add(s.json());
    all.add("symbols", data);
    all.add("functions", out);
    try (Writer w = new OutputStreamWriter(new FileOutputStream(getScriptArgs()[0]), "UTF-8")) { new Gson().toJson(all, w); }
  }
  record Symbol_(String name, long address, String type, int size) {
    JsonObject json() { JsonObject o = new JsonObject(); o.addProperty("name", name); o.addProperty("address", "0x" + Long.toHexString(address)); o.addProperty("type", type); o.addProperty("size", size); return o; }
  }
  // Data labels, so that a printed name can be given its address.
  List<Symbol_> symbols() {
    List<Symbol_> out = new ArrayList<>();
    for (var s : currentProgram.getSymbolTable().getAllSymbols(true)) {
      if (!s.getAddress().isMemoryAddress()) continue;
      Data d = getDataAt(s.getAddress());
      out.add(new Symbol_(s.getName(), s.getAddress().getOffset(), d == null ? "" : d.getDataType().getDisplayName(), d == null ? 0 : d.getLength()));
    }
    return out;
  }
}
