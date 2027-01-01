#pragma once
struct ExitChain { typedef void (*Fn)(); static Fn fn; static void add(Fn f, char const *) { fn = f; } };
