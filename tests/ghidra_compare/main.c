/* The analysed program: the library and this. The harness calls the library.
   cave is executable but not code; it receives the jump to a recovered function. */
__attribute__((section("__TEXT,__const"), used, aligned(16))) const unsigned char harness_cave[32] = {1};
__attribute__((used)) void *volatile harness_slot = (void *)harness_cave;
int main(void) { return harness_slot == 0; }
