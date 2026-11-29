local function permute(a,b,c) return c,a,b,c end
local function compute(a,b) return a*b+a end
local function update(t,k,v) t[k]=v; return t[k],t end
local function spread(head,...) return head,... end
local function relay(f,...) return f(...) end
local function fixed(f,a) local x,y,z=f(a); return z,x,y end
local function literal() return "A\0009",true,nil end
local function branch(a,b) if a then return b else return a end end
local function loop(n) local s=0; for i=1,n do s=s+i end; return s end
local function capture(x) return function() return x end end
return permute,compute,update,spread,relay,fixed,literal,branch,loop,capture
