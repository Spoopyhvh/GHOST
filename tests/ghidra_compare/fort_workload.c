#include "harness.h"
#include "lib/fort.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static uint64_t render(ft_table_t *t) {
    const char *text = ft_to_string(t);
    require(text && *text);
    size_t n = strlen(text);
    require(n < 65536);
    BYTES("render", text, n);
    SHOW("rows", ft_row_count(t));
    SHOW("columns", ft_col_count(t));
    SHOW("cursor row", ft_cur_row(t));
    SHOW("cursor column", ft_cur_col(t));
    return hash(text, n);
}

static void workload(void) {
    static const struct ft_border_style border = {
        {"-", "-", "-", "|", "+", "+"}, {"=", "=", "=", "!", "#", "#"}, "~"
    };
    const char *rows[] = {"north", "one\ntwo", "3", "south", "", "5"};
    const char *footer[] = {"key", "value", "count"};
    for (int i = 0; i < 18; ++i) {
        ft_table_t *t = ft_create_table();
        require(t && ft_is_empty(t));
        if (i % 2) require(ft_set_border_style(t, &border) == 0);
        require(ft_set_tbl_prop(t, FT_TPROP_LEFT_MARGIN, i % 4) == 0);
        require(ft_set_cell_prop(t, 0, FT_ANY_COLUMN, FT_CPROP_ROW_TYPE, FT_ROW_HEADER) == 0);
        require(ft_set_cell_prop(t, FT_ANY_ROW, 1, FT_CPROP_TEXT_ALIGN, i % 3) == 0);
        require(ft_set_cell_prop(t, FT_ANY_ROW, 2, FT_CPROP_MIN_WIDTH, 6 + i) == 0);
        require(ft_row_write_ln(t, 3, footer) == 0);
        require(ft_table_write_ln(t, 2, 3, rows) == 0);
        require(ft_add_separator(t) == 0);
        for (int j = 0; j <= i; ++j)
            require(ft_printf_ln(t, "item-%d|%08x|%d", j, (unsigned)rnd(), j * i) == 3);
        require(ft_write(t, "sum", "wide") == 0);
        require(ft_set_cell_span(t, ft_cur_row(t), 1, 2) == 0);
        require(ft_ln(t) == 0);
        require(ft_write_ln(t, "tail", "note", "end") == 0);
        require(!ft_is_empty(t) && ft_row_count(t) == (size_t)i + 6 && ft_col_count(t) == 3);
        uint64_t original = render(t);
        ft_table_t *copy = ft_copy_table(t);
        require(copy && render(copy) == original);
        ft_set_cur_cell(copy, 1, 0);
        require(ft_row_write(copy, 3, footer) == 0);
        require(ft_erase_range(copy, 2, 0, 2, 2) == 0);
        require(render(copy) != original && render(t) == original);
        ft_destroy_table(copy);
        ft_destroy_table(t);
    }
}
