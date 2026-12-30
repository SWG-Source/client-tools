// Vertex programs from their own source: the game's text (assembler or HLSL) becomes the body of a WebGL vertex program.
// Vertex.cpp puts the same head and tail around it as around every other vertex program.
//
// Assembler is translated line by line. HLSL is run once with names instead of numbers: every call is followed, conditions
// that are known (such as "dot3") are decided here, and what remains is a list of assignments. What this file does not know
// it does not guess: it gives up and says which word it did not understand.
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <map>
#include <string>
#include <vector>
namespace VertexSource{
// Gives an include file's text; it must stay valid and where it is. false: there is no such file.
typedef bool (*Include)(char const*name,char const**text,size_t*length);
struct Result{
 char*body;size_t length; // malloc
 unsigned writes;         // bits 0 to 7: texture coordinates; 8 and 9: the two colours
 char error[192];
};
using std::string;
struct Stop{string why;};
void stop(string const&why){Stop s;s.why=why;throw s;}
string number(int i){char b[16];snprintf(b,sizeof b,"%d",i);return b;}
// Vertex.cpp has already worked out this product under the name "clip". Every program that places its vertices this way uses
// that one line, so that several passes over the same surface land on the same bits.
char const*const placed="vec4(dot(vc[0],position),dot(vc[1],position),dot(vc[2],position),dot(vc[3],position))";
string literal(double d){
 char b[40];snprintf(b,sizeof b,"%.9g",d);
 if(!strpbrk(b,".eni"))strcat(b,".");
 return d<0?"("+string(b)+")":string(b);
}

// ------------------------------------------------------------------ text to words
// Every different word exists once; a token only points to it. "reader" and "meaning": what the file being read defines it as.
struct Word;
struct Token{
 enum Kind{Name,Number,Sign,End} kind;
 bool first; // first of its line
 Word*word;
 Token():kind(End),first(false),word(0){}
 inline string const&text()const;
 inline bool is(char const*s)const;
};
struct Word{string text;unsigned reader;std::vector<Token> meaning;Word():reader(0){}};
string const&Token::text()const{return word->text;}
bool Token::is(char const*s)const{char const*a=word->text.c_str();while(*a&&*a==*s){++a;++s;}return *a==*s;}
Word*word(string const&s){
 static std::map<string,Word> all;Word&w=all[s];
 if(w.text.empty())w.text=s;
 return &w;
}
typedef std::vector<Token> Tokens;
bool letter(char c){return (c>='a'&&c<='z')||(c>='A'&&c<='Z')||c=='_';}
void split(string const&s,Tokens&out){
 bool first=true;
 for(size_t i=0;i<s.size();){
  if(isspace((unsigned char)s[i])){++i;continue;}
  Token t;t.first=first;first=false;size_t const from=i;
  if(letter(s[i])){t.kind=Token::Name;while(i<s.size()&&(letter(s[i])||isdigit((unsigned char)s[i])))++i;}
  else if(isdigit((unsigned char)s[i])||(s[i]=='.'&&i+1<s.size()&&isdigit((unsigned char)s[i+1]))){
   t.kind=Token::Number;
   while(i<s.size()&&(isalnum((unsigned char)s[i])||s[i]=='.'||((s[i]=='-'||s[i]=='+')&&(s[i-1]=='e'||s[i-1]=='E'))))++i;
  }else if(s[i]=='"'){
   t.kind=Token::Sign;++i;while(i<s.size()&&s[i]!='"')++i;
   if(i<s.size())++i;
  }else{
   t.kind=Token::Sign;++i;
   if(i<s.size()&&s[i]=='='&&strchr("+-*/<>=!",s[i-1]))++i;
   else if(i<s.size()&&s[i]==s[i-1]&&strchr("&|",s[i]))++i;
  }
  t.word=word(s.substr(from,i-from));out.push_back(t);
 }
}
// Without comments; a line that ends in a backslash goes on.
string plain(char const*p,size_t n){
 string s;s.reserve(n);
 for(size_t i=0;i<n&&p[i];){
  if(p[i]=='/'&&i+1<n&&p[i+1]=='/'){while(i<n&&p[i]&&p[i]!='\n')++i;}
  else if(p[i]=='/'&&i+1<n&&p[i+1]=='*'){
   i+=2;while(i+1<n&&!(p[i]=='*'&&p[i+1]=='/')){if(p[i]=='\n')s+='\n';++i;}
   i+=2;s+=' ';
  }else if(p[i]=='\\'){
   size_t j=i+1;while(j<n&&(p[j]==' '||p[j]=='\t'||p[j]=='\r'))++j;
   if(j<n&&p[j]=='\n'){i=j+1;s+=' ';}else s+=p[i++];
  }else if(p[i]=='\r')++i;
  else s+=p[i++];
 }
 return s;
}

struct Reader{
 Include include;bool assembler;
 unsigned self; // the words this file defines carry it
 std::map<string,std::vector<string> > constants; // "#pragma def"
 Tokens out;
 bool head;int sets;bool wide[8]; // the texture coordinate sets the program names at its top, in their order
 Reader(Include i,bool a):include(i),assembler(a),head(true),sets(0){
  static unsigned count=0;self=++count;
  memset(wide,0,sizeof wide);
  if(a){char const*const v[]={"0.","0.5","1.","1.44269504"};constants["c95"]=std::vector<string>(v,v+4);} // assembler programs find these four there
 }

 void expand(Token const&t,Tokens&to,int depth){
  if(t.kind!=Token::Name||t.word->reader!=self){to.push_back(t);return;}
  if(depth>16)stop("a name that is defined by itself: "+t.text());
  size_t const from=to.size();
  Tokens const&m=t.word->meaning;
  for(size_t i=0;i<m.size();++i)expand(m[i],to,depth+1);
  for(size_t i=from;i<to.size();++i)to[i].first=i==from&&t.first;
 }
 void define(string const&name,Tokens const&t){Word*const w=word(name);w->reader=self;w->meaning=t;}
 bool condition(Tokens const&line,size_t i){
  Tokens t;for(;i<line.size();++i)expand(line[i],t,0);
  if(t.size()!=3)stop("condition of #if");
  int const a=t[0].kind==Token::Number?atoi(t[0].text().c_str()):0,b=t[2].kind==Token::Number?atoi(t[2].text().c_str()):0;
  string const&o=t[1].text();
  if(o==">=")return a>=b; if(o=="<=")return a<=b; if(o==">")return a>b; if(o=="<")return a<b; if(o=="==")return a==b; if(o=="!=")return a!=b;
  stop("condition of #if: "+o);return false;
 }
 // The engine gives set number i to the i-th name, whatever number the file says.
 void set(string const&name,string const&tag){
  if(sets>=8)stop("more than eight texture coordinate sets");
  string const stem=assembler?"vTextureCoordinateSet":"textureCoordinateSet";
  Tokens t;split(stem+number(sets),t);define(name,t);
  wide[sets++]=tag=="DOT3";
 }
 void body(){
  if(!head)return;
  head=false;
  if(assembler||!sets)return;
  string s;
  for(int i=0;i<sets;++i)s+=string(wide[i]?"float4":"float2")+" textureCoordinateSet"+number(i)+":TEXCOORD"+number(i)+";";
  Tokens t;split(s,t);define("DECLARE_textureCoordinateSets",t);
 }
 static void cut(char const*p,size_t n,std::vector<Tokens>&lines){
  string const s=plain(p,n);
  for(size_t at=0;at<s.size();){
   size_t end=s.find('\n',at);if(end==string::npos)end=s.size();
   Tokens t;split(s.substr(at,end-at),t);at=end+1;
   if(!t.empty()){lines.push_back(Tokens());lines.back().swap(t);}
  }
 }
 // The include files are the same few for every program: each is cut into words once.
 static std::vector<Tokens> const&file(char const*p,size_t n){
  static std::map<char const*,std::vector<Tokens> > known;
  std::map<char const*,std::vector<Tokens> >::iterator f=known.find(p);
  if(f==known.end()){f=known.insert(std::make_pair(p,std::vector<Tokens>())).first;cut(p,n,f->second);}
  return f->second;
 }
 void read(char const*p,size_t n,int depth){
  if(depth>8)stop("include files inside each other");
  std::vector<Tokens> own;std::vector<Tokens> const&lines=depth?file(p,n):(cut(p,n,own),own);
  std::vector<char> on; // 0 = off, 1 = on, 2 = off, an earlier branch was on
  for(size_t l=0;l<lines.size();++l){
   Tokens const&t=lines[l];
   bool active=true;for(size_t i=0;i<on.size();++i)active=active&&on[i]==1;
   if(t[0].text()!="#"){
    if(!active)continue;
    body();for(size_t i=0;i<t.size();++i)expand(t[i],out,0);
    continue;
   }
   if(t.size()<2)continue;
   string const&d=t[1].text();
   if(d=="if"){on.push_back(active&&condition(t,2)?1:0);continue;}
   if(d=="else"||d=="endif"){
    if(on.empty())stop("#"+d+" without #if");
    if(d=="endif")on.pop_back();else on.back()=on.back()==0?1:2;
    continue;
   }
   if(!active)continue;
   if(d=="define"){
    if(t.size()<3)stop("#define");
    string const&name=t[2].text(),stem=assembler?"vTextureCoordinateSet":"textureCoordinateSet";
    if(head&&!name.compare(0,stem.size(),stem)){set(name,name.substr(stem.size()));continue;}
    if(word(name)->reader==self&&name=="DECLARE_textureCoordinateSets")continue;
    if(head&&name=="DECLARE_textureCoordinateSets"&&sets){body();continue;}
    define(name,Tokens(t.begin()+3,t.end()));
   }else if(d=="include"){
    if(t.size()<3||t[2].text()[0]!='"')stop("#include");
    body();
    string f=t[2].text().substr(1,t[2].text().size()-2);
    if(!f.compare(0,6,"../../"))f.erase(0,6);
    char const*text=0;size_t length=0;
    if(!include||!include(f.c_str(),&text,&length)||!text)stop("include file not found: "+f);
    read(text,length,depth+1);
   }else if(d=="pragma"){
    if(t.size()>=5&&t[2].text()=="def"){ // def ( vs , c95 , a , b , c , d )
     std::vector<string> v;string value;
     for(size_t i=8;i<t.size();++i){
      if(t[i].text()==","||t[i].text()==")"){v.push_back(literal(atof(value.c_str())));value="";}
      else value+=t[i].text();
     }
     if(v.size()!=4||t.size()<8)stop("#pragma def");
     constants[t[6].text()]=v;
    }
   }else stop("#"+d);
  }
  if(!on.empty())stop("#if without #endif");
 }
};

// ------------------------------------------------------------------ assembler
struct Assembler{
 Tokens const&t;std::map<string,std::vector<string> > const&constants;string out;unsigned writes;size_t i;bool moved;
 Assembler(Reader const&r):t(r.out),constants(r.constants),writes(0),i(0),moved(false){}
 int index(string const&s,char const*stem,int below){
  size_t const n=strlen(stem);
  if(s.compare(0,n,stem)||s.size()==n)return -1;
  for(size_t k=n;k<s.size();++k)if(!isdigit((unsigned char)s[k]))return -1;
  int const v=atoi(s.c_str()+n);return v<below?v:-1;
 }
 bool more()const{return i<t.size()&&!t[i].first;}
 string next(){if(!more())stop("line ends early");return t[i++].text();}
 string letters(){
  if(!more()||t[i].text()!=".")return "";
  ++i;string s=next();
  for(size_t k=0;k<s.size();++k){
   char const*c=strchr("rgba",s[k]);if(c)s[k]="xyzw"[c-"rgba"];
   if(!strchr("xyzw",s[k]))stop("components ."+s);
  }
  if(s.size()>4)stop("components ."+s);
  return s;
 }
 string source(){
  bool minus=false;if(more()&&t[i].text()=="-"){minus=true;++i;}
  string const n=next();string r;int k;
  if((k=index(n,"r",12))>=0)r=n;
  else if((k=index(n,"c",96))>=0){
   std::map<string,std::vector<string> >::const_iterator d=constants.find(n);
   if(d!=constants.end())r="vec4("+d->second[0]+","+d->second[1]+","+d->second[2]+","+d->second[3]+")";
   else if(k<68)r="vc["+number(k)+"]";
   else stop("constant "+n);
  }else if((k=index(n,"v",15))>=0){
   if(k==0)r="position";else if(k==3)r="vec4(normal,0.)";else if(k==5)r="col";else if(k==6)r="secondary";
   else if(k>=7)r="uv"+number(k-7);else stop("input "+n);
  }else stop("source "+n);
  string s=letters();
  // c15.x is one name in the game's list of constants; a selection after it selects from that.
  if(more()&&t[i].text()=="."){string const u=letters();string v;for(size_t j=0;j<u.size();++j){size_t const c=strchr("xyzw",u[j])-"xyzw";v+=s[c<s.size()?c:s.size()-1];}s=v;}
  if(!s.empty()){while(s.size()<4)s+=s[s.size()-1];r+="."+s;}
  return "("+string(minus?"-":"")+r+")";
 }
 void comma(){if(next()!=",")stop("comma expected");}
 string dots(string const&a,string const&b,int rows,bool three){ // b is "(vc[N])" or a temporary, and the ones after it
  string s="vec4(";
  size_t const digit=b.find_first_of("0123456789");if(digit==string::npos||b.find('.')!=string::npos)stop("matrix "+b);
  int const base=atoi(b.c_str()+digit);string const stem=b.substr(0,digit);
  size_t rest=digit;while(isdigit((unsigned char)b[rest]))++rest;
  for(int k=0;k<rows;++k){
   string const c=stem+number(base+k)+b.substr(rest);
   s+=string(k?",":"")+"dot("+a+(three?".xyz":"")+","+c+(three?".xyz":"")+")";
  }
  return s+(rows==4?")":",0.)");
 }
 void run(){
  out="vec4 fogTerm=vec4(1.);";
  for(int k=0;k<12;++k)out+="vec4 r"+number(k)+"=vec4(0.);";
  while(i<t.size()){
   string const op=t[i++].text();
   if(op=="TARGET"||!op.compare(0,4,"dcl_")){while(more())++i;continue;}
   string to=next();int k;
   if(to=="oPos")to="clip";
   else if(to=="oFog")to="fogTerm";
   else if((k=index(to,"oD",2))>=0){to="v"+number(k);writes|=256u<<k;}
   else if((k=index(to,"oT",8))>=0){to="t"+number(k);writes|=1u<<k;}
   else if(index(to,"r",12)<0)stop("target "+to);
   string mask=letters();if(mask.empty())mask="xyzw";
   std::vector<string> a;while(more()){comma();a.push_back(source());}
   string e;size_t need=2;
   if(op=="mov"){need=1;if(a.size()==1)e="("+a[0]+")";}
   else if(op=="rcp"||op=="rsq"||op=="exp"||op=="lit"){
    need=1;
    if(a.size()==1)e=op=="rcp"?"(vec4(rcpNative("+a[0]+".x)))":op=="rsq"?"(vec4(inversesqrt(max(1.e-36,abs("+a[0]+".x)))))":
      op=="exp"?"(vec4(exp2("+a[0]+".x)))":"(litAsm("+a[0]+"))";
   }else if(op=="mad"){need=3;if(a.size()==3)e="("+a[0]+"*"+a[1]+"+"+a[2]+")";}
   else if(a.size()==2){
    if(op=="mul")e="("+a[0]+"*"+a[1]+")";
    else if(op=="add")e="("+a[0]+"+"+a[1]+")";
    else if(op=="sub")e="("+a[0]+"-"+a[1]+")";
    else if(op=="max"||op=="min")e="("+op+"("+a[0]+","+a[1]+"))";
    else if(op=="dp3")e="(vec4(dot("+a[0]+".xyz,"+a[1]+".xyz)))";
    else if(op=="dp4")e="(vec4(dot("+a[0]+","+a[1]+")))";
    else if(op=="dst")e="(vec4(1.,"+a[0]+".y*"+a[1]+".y,"+a[0]+".z,"+a[1]+".w))";
    else if(op=="m4x4")e="("+dots(a[0],a[1],4,false)+")";
    else if(op=="m4x3")e="("+dots(a[0],a[1],3,false)+")";
    else if(op=="m3x3")e="("+dots(a[0],a[1],3,true)+")";
   }
   if(e.empty()||a.size()!=need)stop("instruction "+op);
   if(to=="clip"){
    if(op=="m4x4"&&a[0]=="(position)"&&a[1]=="(vc[0])"&&mask=="xyzw"&&!moved)continue;
    moved=true;
   }
   out+=to+"."+mask+"="+e+"."+mask+";\n";
  }
  out+="vf=fogTerm.x;\n";
 }
};

// ------------------------------------------------------------------ HLSL
struct Type{
 enum Kind{Void,Number,Matrix,Struct} kind;
 int n,rows,id;bool flag; // flag: bool
 Type():kind(Void),n(0),rows(0),id(-1),flag(false){}
};
struct Value{
 enum Kind{None,Number,Matrix,Struct,Array} kind;
 int n;                  // numbers: how many; matrices: numbers per row
 string base,pick;int of; // numbers: a name (or an expression) of "of" numbers, and which of them
 bool simple;            // base is only a name: repeating it costs nothing
 bool known;double k;    // one number whose value is known here
 bool flag;
 bool columns;           // matrix: "in" holds columns, not rows
 int id;std::vector<Value> in;
 Value():kind(None),n(0),of(0),simple(true),known(false),k(0),flag(false),columns(false),id(-1){}
};
struct Field{string name;Type type;int count;string meaning;};
struct Shape{string name;std::vector<Field> fields;};
typedef std::map<string,Value> Scope;

char const*const kinds[]={"","float","vec2","vec3","vec4"};
struct Machine{
 Tokens const&t;size_t i;string out;unsigned writes;int temps,depth;
 std::vector<Shape> shapes;std::map<string,int> shapeOf;std::map<string,size_t> functions; // where a function's result type stands
 Scope world;std::vector<Scope> scopes;
 bool returned;Value result;int maybe; // maybe: inside a condition that is only known while drawing
 Machine(Tokens const&x):t(x),i(0),writes(0),temps(0),depth(0),returned(false),maybe(0){}

 // --- words
 string const&at(size_t k=0)const{static string const none;
  return i+k<t.size()?t[i+k].text():none;}
 bool is(char const*s)const{return i<t.size()&&t[i].is(s);}
 bool take(char const*s){if(!is(s))return false;++i;return true;}
 void need(char const*s){if(!take(s))stop(string("\"")+s+"\" expected, found \""+at()+"\"");}
 string name(){if(i>=t.size()||t[i].kind!=Token::Name)stop("name expected, found \""+at()+"\"");return t[i++].text();}
 void skip(char const*open,char const*close){
  need(open);int d=1;
  for(;d;++i){if(i>=t.size())stop(string(close)+" missing");if(is(open))++d;else if(is(close))--d;}
 }

 // --- numbers
 static string text(Value const&v){
  if(v.kind!=Value::Number)stop("a number was expected");
  if(v.of==1||(int(v.pick.size())==v.of&&v.pick==string("xyzw").substr(0,size_t(v.of))))return v.base;
  return v.base+"."+v.pick;
 }
 static Value make(string const&base,int n,bool simple){
  Value v;v.kind=Value::Number;v.n=v.of=n;v.base=base;v.pick=string("xyzw").substr(0,size_t(n));v.simple=simple;return v;
 }
 static Value constant(double d){Value v=make(literal(d),1,true);v.known=true;v.k=d;return v;}
 Value keep(Value const&v){ // a name for a longer expression
  if(v.kind!=Value::Number||v.simple||v.flag)return v;
  if(v.of==4&&v.base==placed){Value r=v;r.base="clip";r.simple=true;return r;} // "clip" is changed at the very end only
  string const a="a"+number(temps++);out+=string(kinds[v.n])+" "+a+"="+text(v)+";\n";
  return make(a,v.n,true);
 }
 static Value select(Value const&v,string const&s){
  if(v.kind!=Value::Number)stop("components of something that has none");
  string p;
  for(size_t j=0;j<s.size();++j){
   char const*c=strchr("rgba",s[j]);char const l=c?"xyzw"[c-"rgba"]:s[j];char const*w=strchr("xyzw",l);
   if(!w||w-"xyzw">=v.n)stop("components ."+s);
   p+=v.pick[size_t(w-"xyzw")];
  }
  if(p.empty()||p.size()>4)stop("components ."+s);
  if(v.of==1){
   if(p.size()==1)return v;
   return make(string(kinds[p.size()])+"("+v.base+")",int(p.size()),false);
  }
  Value r=v;r.pick=p;r.n=int(p.size());r.known=false;return r;
 }
 static Value fit(Value const&v,int n){ // HLSL cuts longer ones and repeats single ones without asking
  if(v.kind!=Value::Number)stop("a number was expected");
  if(v.n==n)return v;
  if(v.n>n)return select(v,string("xyzw").substr(0,size_t(n)));
  if(v.n!=1)stop("too few components");
  return make(string(kinds[n])+"("+text(v)+")",n,v.known);
 }
 static Value flagged(string const&s){Value v=make(s,1,false);v.flag=true;return v;}
 static Value truth(bool b){Value v=constant(b?1:0);v.flag=true;return v;}

 // --- types
 bool typeAt(size_t p)const{
  if(p>=t.size()||t[p].kind!=Token::Name)return false;
  string const&s=t[p].text();Type x;
  return s=="struct"||s=="void"||basic(s,x)||shapeOf.count(s);
 }
 static bool basic(string const&s,Type&x){
  static char const*const stems[]={"float","half","int","bool"};
  for(int k=0;k<4;++k){
   if(s[0]!=stems[k][0])continue;
   size_t const n=strlen(stems[k]);
   if(s.compare(0,n,stems[k]))continue;
   string const r=s.substr(n);x.flag=k==3;
   if(r.empty()){x.kind=Type::Number;x.n=1;return true;}
   if(r.size()==1&&r[0]>='1'&&r[0]<='4'){x.kind=Type::Number;x.n=r[0]-'0';return true;}
   if(r.size()==3&&r[1]=='x'&&r[0]>='2'&&r[0]<='4'&&r[2]>='2'&&r[2]<='4'){x.kind=Type::Matrix;x.rows=r[0]-'0';x.n=r[2]-'0';return true;}
  }
  return false;
 }
 Type type(){
  while(take("static")||take("const")||take("uniform")){}
  string const s=name();Type x;
  if(s=="void")return x;
  if(basic(s,x))return x;
  std::map<string,int>::iterator f=shapeOf.find(s);
  if(f==shapeOf.end())stop("type "+s);
  x.kind=Type::Struct;x.id=f->second;return x;
 }
 Value convert(Value const&v,Type const&x){
  switch(x.kind){
   case Type::Number:{Value r=fit(v,x.n);if(x.flag&&!r.flag){if(!r.known)stop("a condition was expected");return truth(r.k!=0);}return r;}
   case Type::Matrix:{
    if(v.kind!=Value::Matrix)stop("a matrix was expected");
    Value r=v;int const vectors=v.columns?x.n:x.rows,length=v.columns?x.rows:x.n;
    if(int(v.in.size())<vectors)stop("matrix size");
    r.in.resize(size_t(vectors));for(size_t k=0;k<r.in.size();++k)r.in[k]=fit(r.in[k],length);
    r.n=x.n;return r;
   }
   case Type::Struct:{
    if(v.kind==Value::Struct&&v.id==x.id)return v;
    Value r;r.kind=Value::Struct;r.id=x.id;Shape const&s=shapes[size_t(x.id)];
    for(size_t k=0;k<s.fields.size();++k){
     if(s.fields[k].count)stop("conversion of a list");
     if(v.kind==Value::Number&&v.n==1)r.in.push_back(convert(v,s.fields[k].type));
     else{
      // field by field, in their order: the first fields of the longer one
      if(v.kind!=Value::Struct||k>=v.in.size()||(v.in[k].kind==Value::Number&&v.in[k].n!=s.fields[k].type.n))stop("conversion to "+s.name);
      r.in.push_back(convert(v.in[k],s.fields[k].type));
     }
    }
    return r;
   }
   default:stop("conversion to nothing");
  }
  return v;
 }
 Value empty(Type const&x,int count){
  Value v;
  if(count){v.kind=Value::Array;for(int k=0;k<count;++k)v.in.push_back(empty(x,0));return v;}
  if(x.kind==Type::Number){v.kind=Value::Number;v.n=x.n;v.of=x.n;}
  else if(x.kind==Type::Matrix){v.kind=Value::Matrix;v.n=x.n;Type r;r.kind=Type::Number;r.n=x.n;for(int k=0;k<x.rows;++k)v.in.push_back(empty(r,0));}
  else if(x.kind==Type::Struct){
   v.kind=Value::Struct;v.id=x.id;std::vector<Field> const&f=shapes[size_t(x.id)].fields;
   for(size_t k=0;k<f.size();++k)v.in.push_back(empty(f[k].type,f[k].count));
  }else stop("variable without a type");
  return v;
 }
 // The constants as Direct3D lays them out: every number starts a register, a matrix has one register for each column.
 Value registers(Type const&x,int count,int&r){
  Value v;
  if(count){v.kind=Value::Array;for(int k=0;k<count;++k)v.in.push_back(registers(x,0,r));return v;}
  if(x.kind==Type::Number){
   if(r>=68)stop("constant c"+number(r));
   v=make("vc["+number(r++)+"]",4,true);return fit(v,x.n);
  }
  if(x.kind==Type::Matrix){
   v.kind=Value::Matrix;v.columns=true;v.n=x.n;Type c;c.kind=Type::Number;c.n=x.rows;
   for(int k=0;k<x.n;++k)v.in.push_back(registers(c,0,r));
   return v;
  }
  if(x.kind!=Type::Struct)stop("constant without a type");
  v.kind=Value::Struct;v.id=x.id;std::vector<Field> const&f=shapes[size_t(x.id)].fields;
  for(size_t k=0;k<f.size();++k)v.in.push_back(registers(f[k].type,f[k].count,r));
  return v;
 }

 // --- the file
 int brackets(){
  if(!take("["))return 0;
  Value const v=expression();need("]");
  if(!v.known||v.k<1||v.k>16)stop("size of a list");
  return int(v.k);
 }
 string meaning(string&reg){ // ": COLOR0 : register(v5)"
  string s;
  while(take(":")){
   string const w=name();
   if(w=="register"){need("(");reg=name();need(")");}
   else s=w;
  }
  return s;
 }
 void shape(){
  need("struct");Shape s;s.name=name();need("{");
  while(!take("}")){
   Field f;f.type=type();f.name=name();f.count=brackets();string reg;f.meaning=meaning(reg);
   while(take(";")){}
   s.fields.push_back(f);
  }
  need(";");shapeOf[s.name]=int(shapes.size());shapes.push_back(s);
 }
 void file(){
  while(i<t.size()){
   if(take(";"))continue;
   if(is("struct")){shape();continue;}
   size_t const from=i;
   bool const fixed=is("static");
   if(!fixed&&!is("const")){ // "Type name(": a function, read when it is called
    if(i+2<t.size()&&t[i+2].is("(")){functions[at(1)]=from;i+=2;skip("(",")");while(!is("{"))if(++i>=t.size())stop("function without a body");skip("{","}");continue;}
   }
   Type const x=type();string const n=name();int const count=brackets();string reg;meaning(reg);
   if(fixed){need("=");world[n]=keep(convert(expression(),x));}
   else if(reg.size()>1&&reg[0]=='c'){int r=atoi(reg.c_str()+1);world[n]=registers(x,count,r);}
   else if(reg.size()<2||(reg[0]!='b'&&reg[0]!='v'))stop("constant "+n+" has no register"); // the others are only missed when something reads them
   need(";");
  }
 }

 // --- expressions
 Value binary(string const&o,Value a,Value b){
  if(o=="&&"||o=="||"){
   if(a.known&&b.known)return truth(o=="&&"?a.k&&b.k:a.k||b.k);
   if(a.known)return (a.k!=0)==(o=="&&")?b:a;
   if(b.known)return (b.k!=0)==(o=="&&")?a:b;
   return flagged("("+text(a)+o+text(b)+")");
  }
  if(a.kind!=Value::Number||b.kind!=Value::Number)stop("\""+o+"\" between other things than numbers");
  if(o=="<"||o==">"||o=="<="||o==">="||o=="=="||o=="!="){
   if(a.n!=1||b.n!=1)stop("comparison of several numbers");
   if(a.known&&b.known)return truth(o=="<"?a.k<b.k:o==">"?a.k>b.k:o=="<="?a.k<=b.k:o==">="?a.k>=b.k:o=="=="?a.k==b.k:a.k!=b.k);
   return flagged("("+text(a)+o+text(b)+")");
  }
  if(a.known&&b.known&&(o!="/"||b.k!=0)){
   float const x=float(a.k),y=float(b.k);
   return constant(o=="+"?x+y:o=="-"?x-y:o=="*"?x*y:x/y);
  }
  int const n=a.n==1?b.n:b.n==1?a.n:a.n<b.n?a.n:b.n;
  if(a.n>n)a=fit(a,n);
  if(b.n>n)b=fit(b,n);
  if(o=="/"&&!b.known){ // as the graphics card did it: times one over it, and one over nothing is a large number
   if(b.n!=1)stop("division by several numbers");
   string const r="rcpNative("+text(b)+")";
   return make(a.known&&a.k==1?r:"("+text(a)+"*"+r+")",n,false);
  }
  return make("("+text(a)+o+text(b)+")",n,false);
 }
 Value expression(){
  Value c=level(0);
  if(!take("?"))return c;
  Value a=expression();need(":");Value b=expression();
  if(c.known)return c.k!=0?a:b;
  return choose(c,a,b);
 }
 Value choose(Value const&c,Value const&a,Value const&b){
  if(a.kind==Value::Number){
   if(b.kind!=Value::Number)stop("two different things in one choice");
   if(!a.base.size()&&!b.base.size())return a;
   if(!a.base.size()||!b.base.size())stop("a value that only one branch sets");
   if(text(a)==text(b))return a;
   int const n=a.n>b.n?a.n:b.n;return make("("+text(c)+"?"+text(fit(a,n))+":"+text(fit(b,n))+")",n,false);
  }
  if(a.kind!=b.kind||a.in.size()!=b.in.size()||a.columns!=b.columns)stop("two different things in one choice");
  Value r=a;for(size_t k=0;k<a.in.size();++k)r.in[k]=choose(c,a.in[k],b.in[k]);
  return r;
 }
 Value level(int l){
  static char const*const signs[6][5]={{"||"},{"&&"},{"==","!="},{"<",">","<=",">="},{"+","-"},{"*","/"}};
  if(l==6)return unary();
  Value a=level(l+1);
  for(;;){
   int k=0;while(k<5&&signs[l][k]&&!is(signs[l][k]))++k;
   if(k==5||!signs[l][k])return a;
   string const o=at();++i;a=binary(o,a,level(l+1));
  }
 }
 Value unary(){
  if(take("+"))return unary();
  if(take("-")){
   Value v=unary();
   if(v.known)return constant(-v.k);
   if(v.kind!=Value::Number)stop("\"-\" before something that is no number");
   return make("(-"+text(v)+")",v.n,false);
  }
  if(take("!")){Value v=unary();if(v.known)return truth(v.k==0);if(!v.flag)stop("\"!\" before a number");return flagged("(!"+text(v)+")");}
  if(is("(")&&typeAt(i+1)&&i+2<t.size()&&t[i+2].is(")")){++i;Type const x=type();need(")");return convert(unary(),x);}
  return after(primary());
 }
 Value after(Value v){
  for(;;){
   if(take(".")){v=part(v,name());continue;}
   if(is("[")){++i;Value const k=expression();need("]");if(!k.known)stop("an index that is not known here");v=item(v,int(k.k));continue;}
   return v;
  }
 }
 int field(Value const&v,string const&n)const{
  std::vector<Field> const&f=shapes[size_t(v.id)].fields;
  for(size_t k=0;k<f.size();++k)if(f[k].name==n)return int(k);
  stop("no \""+n+"\" in "+shapes[size_t(v.id)].name);return 0;
 }
 Value part(Value const&v,string const&n){
  if(v.kind==Value::Struct)return used(v.in[size_t(field(v,n))]);
  return select(used(v),n);
 }
 static Value const&used(Value const&v){if(v.kind==Value::Number&&v.base.empty())stop("a value is read before it is set");return v;}
 Value item(Value const&v,int k){
  if(k<0)stop("index");
  if(v.kind==Value::Array||(v.kind==Value::Matrix&&!v.columns)){if(size_t(k)>=v.in.size())stop("index");return used(v.in[size_t(k)]);}
  if(v.kind==Value::Matrix){
   string s;for(size_t j=0;j<v.in.size();++j)s+=(j?",":"")+text(select(v.in[j],string(1,"xyzw"[k&3])));
   return make(string(kinds[v.in.size()])+"("+s+")",int(v.in.size()),false);
  }
  if(v.kind==Value::Number&&k<v.n)return select(v,string(1,"xyzw"[k]));
  stop("index");return v;
 }
 Value primary(){
  if(take("(")){Value const v=expression();need(")");return v;}
  if(i<t.size()&&t[i].kind==Token::Number){
   string s=t[i++].text();char*end=0;double const d=strtod(s.c_str(),&end);
   if(*end&&strcmp(end,"f")&&strcmp(end,"F"))stop("number "+s);
   return constant(double(float(d)));
  }
  if(take("true"))return truth(true);
  if(take("false"))return truth(false);
  if(typeAt(i)&&i+1<t.size()&&t[i+1].is("(")){Type const x=type();return construct(x,arguments());}
  string const n=name();
  if(is("("))return call(n,arguments());
  if(Value const*v=find(n)){ // down to the part that is meant, without copying the whole
   for(;;){
    if(v->kind==Value::Struct&&take("."))v=&v->in[size_t(field(*v,name()))];
    else if(v->kind==Value::Array&&take("[")){
     Value const k=expression();need("]");
     if(!k.known||k.k<0||size_t(k.k)>=v->in.size())stop("index");
     v=&v->in[size_t(k.k)];
    }else return used(*v);
   }
  }
  stop("unknown name "+n);return Value();
 }
 Value*find(string const&n){
  // A function sees its own variables and the file's constants, not its caller's: scopes are cleared in call().
  for(size_t k=scopes.size();k-->0;){Scope::iterator f=scopes[k].find(n);if(f!=scopes[k].end())return &f->second;}
  Scope::iterator f=world.find(n);return f==world.end()?0:&f->second;
 }
 std::vector<Value> arguments(){
  std::vector<Value> a;need("(");
  if(take(")"))return a;
  do a.push_back(expression());while(take(","));
  need(")");return a;
 }
 Value construct(Type const&x,std::vector<Value> const&a){
  if(x.kind==Type::Matrix){
   if(int(a.size())!=x.rows)stop("matrix from single numbers");
   Value v;v.kind=Value::Matrix;v.n=x.n;for(size_t k=0;k<a.size();++k)v.in.push_back(keep(fit(a[k],x.n)));
   return v;
  }
  if(x.kind!=Type::Number)stop("constructor");
  int n=0;string s;for(size_t k=0;k<a.size();++k){n+=a[k].n;s+=(k?",":"")+text(a[k]);}
  if(a.size()==1)return fit(a[0],x.n);
  if(n!=x.n)stop("constructor with the wrong number of numbers");
  return make(string(kinds[n])+"("+s+")",n,false);
 }
 static string sum(Value const&v,Value const&m){ // v.x*m[0]+v.y*m[1]+...
  string s="(";for(size_t k=0;k<m.in.size();++k)s+=(k?"+":"")+text(select(v,string(1,"xyzw"[k])))+"*"+text(m.in[k]);
  return s+")";
 }
 Value multiply(Value a,Value b){
  if(a.kind==Value::Number&&b.kind==Value::Number)return binary("*",a,b);
  bool const left=a.kind==Value::Number;Value v=left?a:b,m=left?b:a;
  if(v.kind!=Value::Number||m.kind!=Value::Matrix)stop("product of two matrices");
  if(v.n==1)stop("matrix times one number");
  v=keep(v);
  bool const dots=left==m.columns; // the vectors of m lie across v
  if(dots){
   int const len=m.in[0].n<v.n?m.in[0].n:v.n;string s;
   for(size_t k=0;k<m.in.size();++k)s+=(k?",":"")+string("dot(")+text(fit(m.in[k],len))+","+text(fit(v,len))+")";
   return make(string(kinds[m.in.size()])+"("+s+")",int(m.in.size()),false);
  }
  if(size_t(v.n)<m.in.size())m.in.resize(size_t(v.n));
  return make(sum(v,m),m.in[0].n,false);
 }
 Value call(string const&f,std::vector<Value> a){
  size_t const n=a.size();
  std::map<string,size_t>::iterator own=functions.find(f);
  if(own!=functions.end())return run(own->second,f,a);
  if(f=="mul"&&n==2)return multiply(a[0],a[1]);
  if(f=="transpose"&&n==1&&a[0].kind==Value::Matrix){Value v=a[0];int const across=int(v.in.size());v.columns=!v.columns;v.n=v.columns?across:v.in[0].n;return v;}
  for(size_t k=0;k<n;++k)if(a[k].kind!=Value::Number)stop(f+" of something that is no number");
  if(n==1){
   Value const x=a[0];string const s=text(x);
   if(f=="normalize"){
    if(x.n==3)return make("unit("+s+")",3,false);
    Value const y=keep(x);return make("("+text(y)+"*inversesqrt(max(1.e-36,dot("+text(y)+","+text(y)+"))))",x.n,false);
   }
   if(f=="saturate")return make("clamp("+s+",0.,1.)",x.n,false);
   if(f=="frac")return make("fract("+s+")",x.n,false);
   if(f=="rsqrt")return make("inversesqrt(max(1.e-36,"+s+"))",x.n,false);
   if(f=="sqrt"&&x.known)return constant(float(__builtin_sqrt(x.k)));
   if(f=="exp"||f=="exp2"||f=="abs"||f=="sin"||f=="cos"||f=="sqrt"||f=="floor")return make(f+"("+s+")",x.n,false);
   if(f=="length")return make("length("+s+")",1,false);
  }
  if(n==2){
   if(f=="dot"){int const m=a[0].n<a[1].n?(a[0].n==1?a[1].n:a[0].n):(a[1].n==1?a[0].n:a[1].n);return make("dot("+text(fit(a[0],m))+","+text(fit(a[1],m))+")",1,false);}
   if(f=="cross")return make("cross("+text(fit(a[0],3))+","+text(fit(a[1],3))+")",3,false);
   int const m=a[0].n==1?a[1].n:a[1].n==1?a[0].n:a[0].n<a[1].n?a[0].n:a[1].n;
   Value const x=fit(a[0],m),y=fit(a[1],m);
   if(f=="max"||f=="min")return make(f+"("+text(x)+","+text(y)+")",m,false);
   if(f=="reflect")return make("reflect("+text(x)+","+text(y)+")",m,false);
   if(f=="pow")return make("pow(abs("+text(x)+"),"+text(y)+")",m,false);
   if(f=="fmod"&&m==1){
    Value const p=keep(x),q=keep(y);string const r="("+text(p)+"-"+text(q)+"*trunc("+text(p)+"/"+text(q)+"))";
    return make(q.known&&q.k!=0?r:"("+text(q)+"!=0.?"+r+":0.)",1,false);
   }
  }
  if(n==3&&f=="lit"&&a[0].n==1&&a[1].n==1&&a[2].n==1)return make("litAsm(vec4("+text(a[0])+","+text(a[1])+",0.,"+text(a[2])+"))",4,false);
  if(n==3&&f=="lerp"){int const m=a[0].n;return make("mix("+text(a[0])+","+text(fit(a[1],m))+","+text(a[2].n==1?a[2]:fit(a[2],m))+")",m,false);}
  stop("function "+f);return Value();
 }
 Value kept(Value const&v){Value r=keep(v);if(v.kind!=Value::Number)for(size_t k=0;k<r.in.size();++k)r.in[k]=kept(r.in[k]);return r;}
 Value run(size_t where,string const&f,std::vector<Value> const&a){
  if(++depth>12)stop("function calls inside each other: "+f);
  size_t const back=i;i=where;
  Type const gives=type();name();need("(");
  Scope mine;size_t k=0;
  if(!take(")")){
   do{Type const x=type();string const n=name();string reg;meaning(reg);if(k>=a.size())stop(f+": too few arguments");mine[n]=kept(convert(a[k++],x));}while(take(","));
   need(")");
  }
  if(k!=a.size())stop(f+": too many arguments");
  string reg;meaning(reg);
  std::vector<Scope> callers;callers.swap(scopes);scopes.push_back(mine);
  bool const was=returned;returned=false;int const might=maybe;maybe=0;
  block();
  if(!returned)stop(f+" ends without a result");
  Value const v=kept(convert(result,gives));
  returned=was;maybe=might;scopes.swap(callers);i=back;--depth;return v;
 }

 // --- statements
 void block(){need("{");scopes.push_back(Scope());while(!is("}")){if(returned){past();}else statement();}++i;scopes.pop_back();}
 void past(){if(is("{")){skip("{","}");return;}while(!is(";"))if(++i>=t.size())stop("; missing");++i;}
 void skipStatement(){
  if(take("if")){skip("(",")");skipStatement();if(take("else"))skipStatement();return;}
  past();
 }
 void inner(){if(is("{"))block();else statement();}
 void statement(){
  if(is("{")){block();return;}
  if(take(";"))return;
  if(take("return")){
   if(maybe)stop("return inside a condition that is only known while drawing");
   result=expression();need(";");returned=true;return;
  }
  if(take("if")){
   need("(");Value c=expression();need(")");
   if(c.known){
    if(c.k!=0)inner();else skipStatement();
    if(take("else")){if(c.k!=0)skipStatement();else inner();}
    return;
   }
   if(!c.flag)stop("a condition was expected");
   string const b="b"+number(temps++);out+="bool "+b+"="+text(c)+";\n";c=flagged(b);
   std::vector<Scope> const before=scopes;++maybe;inner();std::vector<Scope> const yes=scopes;scopes=before;
   if(take("else"))inner();
   --maybe;
   for(size_t k=0;k<scopes.size();++k)for(Scope::iterator v=scopes[k].begin();v!=scopes[k].end();++v){
    Scope::const_iterator const y=yes[k].find(v->first);v->second=kept(choose(c,y->second,v->second));
   }
   return;
  }
  if(typeAt(i)||is("const")||is("static")){
   Type const x=type();
   do{
    string const n=name();int const count=brackets();
    Value v=take("=")?kept(convert(expression(),x)):empty(x,count);
    scopes.back()[n]=v;
   }while(take(","));
   need(";");return;
  }
  string const n=name();Value*v=find(n);if(!v||world.count(n))stop("cannot set "+n);
  string pick;
  for(;;){
   if(take(".")){
    string const m=name();if(!pick.empty())stop("components of components");
    if(v->kind==Value::Struct)v=&v->in[size_t(field(*v,m))];else pick=m;
   }else if(take("[")){
    Value const k=expression();need("]");if(!k.known||v->columns||(v->kind!=Value::Array&&v->kind!=Value::Matrix)||k.k<0||size_t(k.k)>=v->in.size())stop("index");
    v=&v->in[size_t(k.k)];
   }else break;
  }
  string const o=at();++i;
  if(o!="="&&o!="+="&&o!="-="&&o!="*="&&o!="/=")stop("statement "+n+" "+o);
  Value r=expression();need(";");
  if(v->kind!=Value::Number){if(o!="="||!pick.empty())stop("statement "+n);Value const w=kept(r);if(w.kind!=v->kind||w.in.size()!=v->in.size()||w.id!=v->id)stop("cannot set "+n);*v=w;return;}
  if(o!="="){used(*v);r=binary(o.substr(0,1),pick.empty()?*v:select(*v,pick),r);}
  if(pick.empty()||(v->n==1&&pick.size()==1)){*v=keep(fit(r,v->n));return;}
  r=keep(fit(r,int(pick.size())));
  string const a="a"+number(temps++);
  out+=string(kinds[v->n])+" "+a+"="+(v->base.empty()?string(kinds[v->n])+"(0.)":text(*v))+";\n";
  Value w=make(a,v->n,true);out+=text(select(w,pick))+"="+text(r)+";\n";*v=w;
 }

 // --- the program
 Value given(Type const&x,string const&m){
  if(x.kind!=Type::Number)stop("input "+m);
  string s;int d=0;
  if(m=="POSITION0"||m=="POSITION"){s="position";d=4;}
  else if(m=="NORMAL0"||m=="NORMAL")return x.n<4?fit(make("normal",3,true),x.n):keep(make("vec4(normal,1.)",4,false));
  else if(m=="COLOR0"){s="col";d=4;}
  else if(m=="COLOR1"){s="secondary";d=4;}
  else if(m.size()==9&&!m.compare(0,8,"TEXCOORD")&&m[8]>='0'&&m[8]<='7'){s="uv"+m.substr(8);d=4;}
  else stop("input "+m);
  return fit(make(s,d,true),x.n);
 }
 void put(Value const&v,string const&m){
  if(v.kind!=Value::Number)stop("output "+m);
  if(v.base.empty())return; // never set
  string const s=text(v),mask="."+string("xyzw").substr(0,size_t(v.n));
  if(m=="POSITION0"||m=="POSITION"){if(v.n!=4)stop("position of "+number(v.n)+" numbers");if(s!="clip")out+="clip="+s+";\n";}
  else if(m=="FOG"||m=="FOG0")out+="vf="+text(select(v,"x"))+";\n";
  else if(m=="COLOR0"||m=="COLOR1"){int const k=m[5]-'0';out+="v"+number(k)+mask+"="+s+";\n";writes|=256u<<k;}
  else if(m.size()==9&&!m.compare(0,8,"TEXCOORD")&&m[8]>='0'&&m[8]<='7'){out+="t"+m.substr(8)+mask+"="+s+";\n";writes|=1u<<(m[8]-'0');}
  else stop("output "+m);
 }
 void program(){
  file();
  std::map<string,size_t>::iterator m=functions.find("main");if(m==functions.end())stop("no main");
  i=m->second;Type const gives=type();name();need("(");
  std::vector<Value> a;
  if(!is(")"))do{
   Type const x=type();name();string reg;string const how=meaning(reg);
   if(x.kind==Type::Struct){
    Value v;v.kind=Value::Struct;v.id=x.id;std::vector<Field> const&f=shapes[size_t(x.id)].fields;
    for(size_t k=0;k<f.size();++k)v.in.push_back(given(f[k].type,f[k].meaning));
    a.push_back(v);
   }else a.push_back(given(x,how));
  }while(take(","));
  need(")");string reg;string const how=meaning(reg);
  Value const v=run(m->second,"main",a);
  if(gives.kind!=Type::Struct){put(v,how);return;}
  std::vector<Field> const&f=shapes[size_t(gives.id)].fields;
  for(int last=0;last<2;++last)for(size_t k=0;k<f.size();++k)if((!f[k].meaning.compare(0,8,"POSITION"))==(last==1))put(v.in[k],f[k].meaning);
 }
};

// Not for two threads at once. The game's own text of a vertex program -> the middle part of a WebGL vertex program. false: error says what was not understood.
bool translate(Result&r,unsigned char const*p,size_t n,Include include){
 r.body=0;r.length=0;r.writes=0;*r.error=0;
 try{
  char const*s=reinterpret_cast<char const*>(p);size_t i=0;while(i<n&&isspace(p[i]))++i;
  bool const assembler=n-i>=5&&!strncmp(s+i,"//asm",5);
  if(!assembler&&(n-i<6||strncmp(s+i,"//hlsl",6)))stop("neither //asm nor //hlsl at the top");
  Reader reader(include,assembler);reader.read(s,n,0);
  string out;
  if(assembler){Assembler a(reader);a.run();out=a.out;r.writes=a.writes;}
  else{Machine m(reader.out);m.program();out=m.out;r.writes=m.writes;}
  r.body=static_cast<char*>(malloc(out.size()+1));
  if(!r.body)stop("out of memory");
  memcpy(r.body,out.c_str(),out.size()+1);r.length=out.size();return true;
 }catch(Stop const&x){snprintf(r.error,sizeof r.error,"%s",x.why.c_str());return false;}
}
}
