struct Pair { unsigned a,b; };
struct Reader { virtual unsigned read(unsigned x) const { return x+1; } };
using Fn=unsigned(*)(unsigned);
extern "C" {
__attribute__((noinline)) unsigned spills(unsigned a,unsigned b){volatile unsigned x=a+3;return x+b;}
__attribute__((noinline)) unsigned nested(unsigned n){unsigned sum=0;for(unsigned i=0;i<n;i++)for(unsigned j=0;j<i;j++)sum+=j^i;return sum;}
__attribute__((noinline)) unsigned select_case(unsigned x){switch(x){case 1:return 10;case 4:return 11;case 5:return 15;case 8:return 34;case 12:return 2;default:return x*2;}}
__attribute__((noinline)) unsigned recur(unsigned n){return n<2?1:n*recur(n-1);}
__attribute__((noinline)) unsigned fields(const Pair* p,unsigned i){return p[i].b+p[i].a;}
__attribute__((noinline)) unsigned indirect(Fn f,unsigned x){return f(x);}
__attribute__((noinline)) unsigned dispatch(const Reader* r,unsigned x){return r->read(x);}
__attribute__((noinline)) double average(double x,double y){return (x+y)*0.5;}
}
int main(){return spills(1,2);}
