#include <stdio.h>
__attribute__((noinline)) int tally(int n) {
    int total=0;
    while(n>0){total+=(n%3==0)?n:1;--n;}
    return total;
}
__attribute__((noinline)) int answer(void){ return 42; }
int main(int argc,char** argv){puts("GHOST compiler fixture");return tally(argc)+answer();}
