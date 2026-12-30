// JobTrace.h
// For finding a stop or a crash: what every thread did last. It stands in the memory that all threads share, so the page can
// still ask for it (swg_job_trace) when the game thread has stopped. Disabled during normal play.

#ifndef INCLUDED_JobTrace_H
#define INCLUDED_JobTrace_H

#ifdef __EMSCRIPTEN__

#include <emscripten.h>
#include <stdio.h>
#include <string.h>

namespace JobTrace
{
	enum { cms_jobs = 64, cms_threads = 32, cms_name = 72 };

	struct Job
	{
		char const *kind;    // a literal
		double      begin, ms; // ms < 0: runs
		int         thread, frame;
		char        name[cms_name];
	};

	struct Data
	{
		int         on, frame, threads, next;
		double      longMs;
		Job         now[cms_threads]; // the innermost job of each thread that has not ended, or its last one
		Job         ring[cms_jobs];
	};
}

// one for the whole program, without a source file of its own
extern "C" __attribute__((weak)) JobTrace::Data swg_job_trace_data = {};
extern "C" __attribute__((weak)) __thread int swg_job_trace_thread = 0;

namespace JobTrace
{
	inline bool isOn() { return __atomic_load_n(&swg_job_trace_data.on, __ATOMIC_RELAXED) != 0; }

	inline void on(bool const yes)
	{
		if (yes && !isOn())
		{
			swg_job_trace_data.longMs = 50.0;
			__atomic_store_n(&swg_job_trace_data.on, 1, __ATOMIC_RELEASE);
		}
	}

	inline void picture(int const number) { __atomic_store_n(&swg_job_trace_data.frame, number, __ATOMIC_RELAXED); }

	class Scope
	{
	public:

		// tell: a line in the console when it took long. For jobs of the game's thread, where it is a stop.
		Scope(char const * const kind, char const * const name, bool const tell = false) : m_now(0)
		{
			if (!isOn())
				return;
			Data &data = swg_job_trace_data;
			if (!swg_job_trace_thread)
				swg_job_trace_thread = __atomic_add_fetch(&data.threads, 1, __ATOMIC_RELAXED);
			if (swg_job_trace_thread > cms_threads)
				return;
			m_now = data.now + swg_job_trace_thread - 1;
			m_tell = tell;
			m_outer = *m_now;
			m_now->kind = kind;
			m_now->begin = emscripten_get_now();
			m_now->ms = -1.0;
			m_now->thread = swg_job_trace_thread;
			m_now->frame = __atomic_load_n(&data.frame, __ATOMIC_RELAXED);
			strncpy(m_now->name, name ? name : "", cms_name - 1);
			m_now->name[cms_name - 1] = '\0';
		}

		~Scope()
		{
			if (!m_now)
				return;
			Data &data = swg_job_trace_data;
			m_now->ms = emscripten_get_now() - m_now->begin;
			if (m_now->ms >= 0.1) // short ones would push the rest out
				data.ring[static_cast<unsigned>(__atomic_fetch_add(&data.next, 1, __ATOMIC_RELAXED)) % cms_jobs] = *m_now;
			if (m_tell && m_now->ms >= data.longMs)
				printf("JOBTRACE long %s %s ms=%.1f frame=%d\n", m_now->kind, m_now->name, m_now->ms, m_now->frame);
			if (m_outer.kind && m_outer.ms < 0.0)
				*m_now = m_outer;
		}

	private:

		Scope(Scope const &);
		Scope &operator =(Scope const &);

		Job *m_now;
		Job  m_outer;
		bool m_tell;
	};

	inline int print(char * const to, int const room, Job const &job, double const now)
	{
		int const n = job.ms < 0.0 ? snprintf(to, room, "thread %d RUNS %s %s for %.0f ms, picture %d\n", job.thread, job.kind, job.name, now - job.begin, job.frame)
			: snprintf(to, room, "thread %d %s %s took %.1f ms, ended %.0f ms ago, picture %d\n", job.thread, job.kind, job.name, job.ms, now - job.begin - job.ms, job.frame);
		return n < 0 ? 0 : n < room ? n : room - 1;
	}

	// First what runs or ran last on each thread, then the last jobs of all, oldest first. No memory is asked for.
	inline char const *text()
	{
		static char s_text[32768];
		Data const &data = swg_job_trace_data;
		double const now = emscripten_get_now();
		int const room = static_cast<int>(sizeof(s_text));
		int at = snprintf(s_text, room, data.on ? "SWG JOBS at picture %d\n" : "", data.frame);
		for (int i = 0; data.on && i < cms_threads; ++i)
			if (data.now[i].kind)
				at += print(s_text + at, room - at, data.now[i], now);
		unsigned const next = static_cast<unsigned>(data.next);
		for (unsigned i = next < cms_jobs ? 0 : next - cms_jobs; data.on && i != next; ++i)
			if (data.ring[i % cms_jobs].kind)
				at += print(s_text + at, room - at, data.ring[i % cms_jobs], now);
		return s_text;
	}
}

#endif
#endif
