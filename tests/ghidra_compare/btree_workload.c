#include "harness.h"
#include "btree.h"

enum { N = 113 };
typedef struct { uint32_t key, value; } entry;

static void require(int ok) {
    if (!ok) _exit(20);
}

static int compare(const void *a, const void *b, void *data) {
    (void)data;
    uint32_t x = ((const entry *)a)->key, y = ((const entry *)b)->key;
    return (x > y) - (x < y);
}

static int linear(const void *items, size_t n, const void *key, bool *found, void *data) {
    const entry *a = items;
    size_t i = 0;
    while (i < n && compare(a + i, key, data) < 0) i++;
    *found = i < n && compare(a + i, key, data) == 0;
    return (int)i;
}

static bool copy_item(const void *item, void *into, void *data) {
    if (!*(bool *)data) return false;
    memcpy(into, item, sizeof(entry));
    return true;
}

static void same(const entry *got, entry want) {
    require(got && got->key == want.key && got->value == want.value);
}

struct range {
    const entry *items;
    int index, direction, stop;
};

static bool visit(const void *item, void *data) {
    struct range *r = data;
    require(r->index >= 0 && r->index < N);
    same(item, r->items[r->index]);
    r->index += r->direction;
    return r->index != r->stop;
}

static void read_tree(const struct btree *tree, const entry *items) {
    struct range up = {items, 0, 1, N+1}, down = {items, N-1, -1, -2};
    require(btree_ascend(tree, NULL, visit, &up) && up.index == N);
    require(btree_descend(tree, NULL, visit, &down) && down.index == -1);
    uint64_t hint = 0;
    for (int i = 8; i < N-8; i += 9) {
        up = (struct range){items, i, 1, i+6};
        down = (struct range){items, i, -1, i-6};
        require(!btree_ascend_hint(tree, items+i, visit, &up, &hint) && up.index == i+6);
        require(!btree_descend_hint(tree, items+i, visit, &down, &hint) && down.index == i-6);
    }
    struct btree_iter *it = btree_iter_new(tree);
    require(it && btree_iter_first(it));
    for (int i = 0; i < N; i++) {
        same(btree_iter_item(it), items[i]);
        require(btree_iter_next(it) == (i+1 < N));
    }
    require(btree_iter_last(it));
    for (int i = N-1; i >= 0; i--) {
        same(btree_iter_item(it), items[i]);
        require(btree_iter_prev(it) == (i > 0));
    }
    for (int i = 0; i < N; i += 7) {
        entry target = {items[i].key - 1, 0};
        require(btree_iter_seek(it, &target));
        same(btree_iter_item(it), items[i]);
    }
    btree_iter_free(it);
}

static void exercise(int sorted, size_t fanout) {
    bool allow_copy = true;
    struct btree *tree = sorted ? btree_new(sizeof(entry), fanout, compare, &allow_copy)
        : btree_new_with_allocator(malloc, realloc, free, sizeof(entry), fanout, compare, &allow_copy);
    require(tree && !btree_count(tree) && !btree_height(tree));
    if (!sorted) btree_set_searcher(tree, linear);
    btree_set_item_callbacks(tree, copy_item, NULL);
    entry items[N];
    uint64_t hint = 0;
    for (int i = 0; i < N; i++) {
        int k = sorted ? i : (i * 37) % N;
        items[k] = (entry){2u * k + 1, (uint32_t)rnd()};
        const entry *old = sorted ? btree_load(tree, items+k)
            : btree_set_hint(tree, items+k, &hint);
        require(!old && !btree_oom(tree) && btree_count(tree) == (size_t)i+1);
        if (i % 11 == 0) SHOW("height", btree_height(tree));
    }
    same(btree_min(tree), items[0]);
    same(btree_max(tree), items[N-1]);
    struct btree *copy = btree_clone(tree);
    require(copy && btree_count(copy) == N);
    for (int i = 0; i < N; i++) {
        entry item = items[i];
        if (i % 3 == 0) {
            item.value ^= 0x5050;
            same(btree_set(tree, &item), items[i]);
        }
        const entry *got = btree_get_hint(tree, &item, &hint);
        same(got, item);
        BYTES("pair", got, sizeof *got);
        same(btree_get(copy, &item), items[i]);
        require(!btree_get(tree, &(entry){item.key+1, 0}));
    }
    read_tree(copy, items);
    for (int i = 0; i < N; i++) {
        int k = (i * 41) % N;
        entry item = items[k];
        if (k % 3 == 0) item.value ^= 0x5050;
        same(i % 2 ? btree_delete(tree, &item) : btree_delete_hint(tree, &item, &hint), item);
        require(!btree_delete(tree, &item) && btree_count(tree) == (size_t)(N-i-1));
    }
    require(!btree_min(tree) && !btree_max(tree));
    for (int i = 0; i < N; i++) {
        int k = i % 2 ? N-1-i/2 : i/2;
        same(i % 2 ? btree_pop_max(copy) : btree_pop_min(copy), items[k]);
    }
    require(!btree_pop_max(copy) && !btree_pop_min(copy));
    allow_copy = false;
    require(!btree_set(tree, items) && btree_oom(tree) && !btree_count(tree));
    allow_copy = true;
    require(!btree_set(tree, items) && !btree_oom(tree));
    same(btree_get(tree, items), items[0]);
    btree_clear(tree);
    require(!btree_count(tree) && !btree_height(tree));
    btree_free(copy);
    btree_free(tree);
}

static void workload(void) {
    exercise(1, 8);
    exercise(0, 16);
    exercise(1, 0);
}
