#include "harness.h"
#include "cJSON.h"
static long live;
static void *take(size_t n) { live++; return malloc(n); }
static void give(void *p) { if (p) live--; free(p); }
static void show(const char *name, const cJSON *v) {
  char *a = cJSON_Print(v), *b = cJSON_PrintUnformatted(v); TEXT(name, a); TEXT(name, b); cJSON_free(a); cJSON_free(b);
}
static const char *texts[] = {
  "{\"a\":1,\"b\":[true,false,null,-0,1.5e3,-2.25E-2,123456789012,1e400],\"c\":{\"d\":\"x\\u00e9\\ud83d\\ude00\\n\\t\\\"\\\\\\/\\b\\f\\r\"},\"A\":\"second\"}",
  "[]", "{}", " [ 1 , 2 , [ 3 , { \"k\" : [ ] } ] ] ", "\"plain\"", "0.1", "-17", "true", "null", "\xEF\xBB\xBF[1]", "[1,2", "{\"a\" 1}", "[1 2]", "\"\\ud83d\"", "\"\\x\"", "nul", "", "[1] tail", "{\"a\":}", "[\"\\u0000z\"]", "3.0000000000000004", "2147483648", "-2147483649", "\"\x01\x1f\x7f\""};
static void workload(void) {
  TEXT("version", cJSON_Version());
  for (int hooked = 0; hooked < 2; hooked++) {
    cJSON_Hooks h = {take, give}; cJSON_InitHooks(hooked ? &h : 0);
    for (size_t i = 0; i < sizeof texts / sizeof *texts; i++) {
      const char *end = 0; cJSON *v = cJSON_Parse(texts[i]); SHOW("parsed", v != 0);
      const char *bad = cJSON_GetErrorPtr(); SHOW("error", bad && bad >= texts[i] ? bad - texts[i] : -1);
      show("value", v);
      cJSON *w = cJSON_ParseWithOpts(texts[i], &end, 1); SHOW("strict", w != 0); SHOW("end", end ? end - texts[i] : -1);
      cJSON *n = cJSON_ParseWithLength(texts[i], strlen(texts[i]) / 2); SHOW("half", n != 0);
      cJSON *copy = cJSON_Duplicate(v, 1), *flat = cJSON_Duplicate(v, 0);
      SHOW("same", cJSON_Compare(v, copy, 1)); SHOW("loose", cJSON_Compare(v, w, 0)); SHOW("flat", cJSON_Compare(v, flat, 1)); show("copy", copy); show("flat", flat);
      char room[700]; for (int k = 1; k < 700; k += 60) { SHOW("fits", cJSON_PrintPreallocated(v, room, k, k & 1)); }
      char *p = cJSON_PrintBuffered(v, 3, 1); TEXT("buffered", p); cJSON_free(p);
      cJSON_Delete(v); cJSON_Delete(w); cJSON_Delete(n); cJSON_Delete(copy); cJSON_Delete(flat);
      char small[300]; snprintf(small, 300, "%s", texts[i]); if (small[0] != '"' || i == 4) { cJSON_Minify(small); TEXT("minified", small); }
    }
    char comments[] = "{ /* one */ \"a // b\" : 1, // two\n \"c\\\"\" : [ 2 ] /* end */ }"; cJSON_Minify(comments); TEXT("minified", comments);
    cJSON *o = cJSON_CreateObject(), *l = cJSON_CreateArray();
    int ints[] = {3, -1, 2147483647}; float floats[] = {0.5f, -1.25f, 3e9f}; double doubles[] = {1e-7, 123456.789, 1e17}; const char *words[] = {"one", "", "three"};
    cJSON_AddItemToArray(l, cJSON_CreateIntArray(ints, 3)); cJSON_AddItemToArray(l, cJSON_CreateFloatArray(floats, 3)); cJSON_AddItemToArray(l, cJSON_CreateDoubleArray(doubles, 3)); cJSON_AddItemToArray(l, cJSON_CreateStringArray(words, 3));
    SHOW("add", cJSON_AddItemToObject(o, "list", l)); SHOW("add", cJSON_AddItemToObjectCS(o, "fixed", cJSON_CreateBool(1)));
    cJSON_AddNullToObject(o, "null"); cJSON_AddTrueToObject(o, "true"); cJSON_AddFalseToObject(o, "false"); cJSON_AddBoolToObject(o, "bool", 0); cJSON_AddNumberToObject(o, "number", 12.75); cJSON_AddStringToObject(o, "string", "text"); cJSON_AddRawToObject(o, "raw", "[1,{}]"); cJSON_AddItemToObject(cJSON_AddObjectToObject(o, "object"), "x", cJSON_CreateNull()); cJSON_AddArrayToObject(o, "array");
    show("built", o);
    SHOW("ref", cJSON_AddItemReferenceToArray(cJSON_GetObjectItem(o, "ARRAY"), cJSON_GetObjectItem(o, "number"))); SHOW("ref", cJSON_AddItemReferenceToObject(o, "again", cJSON_GetObjectItem(o, "string")));
    cJSON *sr = cJSON_CreateStringReference("borrowed"), *orf = cJSON_CreateObjectReference(o->child), *ar = cJSON_CreateArrayReference(l->child), *raw = cJSON_CreateRaw("7"), *t = cJSON_CreateTrue(), *f = cJSON_CreateFalse();
    show("sr", sr); show("ar", ar); cJSON_Delete(sr); cJSON_Delete(orf); cJSON_Delete(ar);
    SHOW("israw", cJSON_IsRaw(raw)); SHOW("istrue", cJSON_IsTrue(t)); SHOW("isfalse", cJSON_IsFalse(f)); cJSON_Delete(raw); cJSON_Delete(t); cJSON_Delete(f);
    SHOW("size", cJSON_GetArraySize(o)); TEXT("item", cJSON_GetStringValue(cJSON_GetArrayItem(cJSON_GetArrayItem(l, 3), 2))); SHOW("none", cJSON_GetArrayItem(l, 9) != 0); SHOW("neg", cJSON_GetArrayItem(l, -1) != 0);
    SHOW("num", cJSON_GetNumberValue(cJSON_GetObjectItem(o, "number")) * 100); SHOW("nan", cJSON_GetNumberValue(l) != cJSON_GetNumberValue(l)); SHOW("has", cJSON_HasObjectItem(o, "TRUE")); SHOW("case", cJSON_GetObjectItemCaseSensitive(o, "TRUE") != 0);
    for (cJSON *c = o->child; c; c = c->next) printf("%d%d%d%d%d%d%d%d%d%d ", cJSON_IsInvalid(c), cJSON_IsFalse(c), cJSON_IsTrue(c), cJSON_IsBool(c), cJSON_IsNull(c), cJSON_IsNumber(c), cJSON_IsString(c), cJSON_IsArray(c), cJSON_IsObject(c), cJSON_IsRaw(c)); puts("");
    SHOW("insert", cJSON_InsertItemInArray(l, 1, cJSON_CreateString("inserted"))); SHOW("insert", cJSON_InsertItemInArray(l, 50, cJSON_CreateNumber(-0.0))); SHOW("replace", cJSON_ReplaceItemInArray(l, 0, cJSON_CreateNumber(1e300)));
    SHOW("replace", cJSON_ReplaceItemInObject(o, "NULL", cJSON_CreateNumber(5))); SHOW("replace", cJSON_ReplaceItemInObjectCaseSensitive(o, "true", cJSON_CreateString("yes")));
    SHOW("via", cJSON_ReplaceItemViaPointer(l, l->child, cJSON_CreateString("first"))); show("edited", o);
    cJSON *num = cJSON_GetObjectItem(o, "number"); SHOW("set", cJSON_SetNumberHelper(num, 1e10)); SHOW("int", num->valueint); SHOW("set", cJSON_SetNumberHelper(num, -1e10)); SHOW("int", num->valueint); cJSON_DeleteItemFromObject(o, "again"); TEXT("str", cJSON_SetValuestring(cJSON_GetObjectItem(o, "string"), "a much longer text than before")); TEXT("str", cJSON_SetValuestring(cJSON_GetObjectItem(o, "string"), "short"));
    cJSON_DeleteItemFromArray(l, 1); cJSON_DeleteItemFromObject(o, "BOOL"); cJSON_DeleteItemFromObjectCaseSensitive(o, "raw"); cJSON *x = cJSON_DetachItemFromArray(l, 0), *y = cJSON_DetachItemFromObject(o, "OBJECT"), *z = cJSON_DetachItemFromObjectCaseSensitive(o, "OBJECT"), *q = cJSON_DetachItemViaPointer(l, l->child);
    show("x", x); show("y", y); SHOW("z", z != 0); show("q", q); show("left", o); cJSON_Delete(x); cJSON_Delete(y); cJSON_Delete(q); cJSON_Delete(o); void *m = cJSON_malloc(10); cJSON_free(m); SHOW("live", live);
  }
}
