#include "harness.h"
#include "parson.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static void workload(void) {
    const char *inputs[] = {
        "{\"items\":[],\"meta\":{}}",
        "{\"items\":[null,false,true,1.25e-3],\"title\":\"\\u03c0\\n\\t\"}",
        "{\"items\":[{\"nested\":[1,-1,[]]}],\"meta\":{\"name\":\"old\"}}",
        "/* example */ {\"items\":[\"\\ud83c\\udf10\", 0], \"slash\":\"a/b\"}"
    };
    JSON_Value *schema = json_parse_string("{\"items\":[]}");
    require(schema != NULL);
    for (int i = 0; i < 32; i++) {
        JSON_Value *root = json_parse_string_with_comments(inputs[i % 4]);
        require(root != NULL && json_validate(schema, root) == JSONSuccess);
        JSON_Object *obj = json_value_get_object(root);
        JSON_Array *array = json_object_get_array(obj, "items");
        require(obj && array);
        char key[64];
        for (int j = 0; j <= i; j++) {
            snprintf(key, sizeof key, "group.k%d", j);
            require(json_object_dotset_number(obj, key, (int)(rnd() % 1024) - 512) == JSONSuccess);
            SHOW("number", json_object_dotget_number(obj, key));
            require(json_array_append_number(array, j * 0.75) == JSONSuccess);
        }
        require(json_object_dotset_string(obj, "meta.name", "a \"quoted\" value") == JSONSuccess);
        TEXT("name", json_object_dotget_string(obj, "meta.name"));
        require(json_array_append_boolean(array, i & 1) == JSONSuccess);
        require(json_array_append_null(array) == JSONSuccess);
        require(json_array_replace_string(array, 0, "replacement") == JSONSuccess);
        SHOW("count", json_array_get_count(array));
        TEXT("first", json_array_get_string(array, 0));
        JSON_Value *copy = json_value_deep_copy(root);
        require(copy && json_value_equals(root, copy));
        require(json_array_remove(array, 1) == JSONSuccess && !json_value_equals(root, copy));
        require(json_object_dotremove(obj, key) == JSONSuccess);
        SHOW("removed", json_object_dothas_value(obj, key));
        char *pretty = json_serialize_to_string_pretty(copy);
        char *plain = json_serialize_to_string(root);
        require(pretty && plain);
        TEXT("copy", pretty);
        TEXT("root", plain);
        JSON_Value *again = json_parse_string(plain);
        require(again && json_value_equals(root, again));
        json_value_free(again);
        json_free_serialized_string(plain);
        json_free_serialized_string(pretty);
        json_value_free(copy);
        json_value_free(root);
    }
    json_value_free(schema);
    const char *bad[] = {"", "[1,", "{\"a\":1,\"a\":2}", "{broken}", "\"\\uZZZZ\""};
    for (int i = 0; i < sizeof bad / sizeof *bad; i++) {
        JSON_Value *value = json_parse_string(bad[i]);
        require(!value);
        SHOW("rejected", i);
    }
}
