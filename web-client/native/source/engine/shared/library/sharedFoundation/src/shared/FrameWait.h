// ======================================================================
//
// FrameWait.h
//
// Waits until a frame is due on a machine whose short waits may be coarse
// (a Windows clock tick is 15.6 ms unless a program asks for a finer one).
//
//   * The lateness of every wait is measured, at start and while running.
//   * It sleeps only as long as it surely wakes in time, then spins the rest.
//   * Only if waits prove coarse it asks for help once (Ops::raise: a page
//     timer that also wakes the sleeper).
//   * If waits stay coarse it does not spin for longer than cs_maxSpin. The
//     frame may then end late, and the next one is due that much earlier, so
//     the average rate stays right as far as the clock allows.
//
// Times are milliseconds.  Ops: double now(); void nap(double); void spin(double); void raise(); void lower();
//
// ======================================================================

#ifndef INCLUDED_FrameWait_H
#define INCLUDED_FrameWait_H

// ======================================================================

template <class Ops> class FrameWait
{
public:

	explicit FrameWait(Ops const & ops) : m_ops(ops), m_count(0), m_raised(false), m_debt(0.0) {}

	void begin()
	{
		for (int i = 0; i < cs_startWaits; ++i)
			nap(1.0);
		check();
	}

	// Debt belongs to the previous limit. Keep timing samples across rate changes
	// but release the page timer when the limiter is switched off.
	void changeLimit(bool const enabled)
	{
		m_debt = 0.0;
		if (!enabled)
		{
			if (m_raised)
				m_ops.lower();
			m_raised = false;
			m_count = 0;
		}
	}

	// start: when this frame began.
	void hold(double const start, double const period)
	{
		double const due = start + period - m_debt;
		double left = due - m_ops.now();
		if (left <= 0.0)
		{
			// The frame was slow by its own work: nothing to catch up, except the part of a debt it used.
			m_debt = 0.0;
			return;
		}

		while (left > 0.0)
		{
			double const reserve = lateness() + cs_slack;
			if (left - reserve >= cs_minimumNap)
				nap(left - reserve);
			else if (left > cs_maxSpin)
				nap(cs_minimumNap);   // coarse waits and no help: may end late, see m_debt
			else
				m_ops.spin(left);
			left = due - m_ops.now();
		}
		check();

		m_debt = (m_raised && -left < period) ? -left : 0.0;
	}

	// Second largest lateness of the recent waits: one hiccup of the machine does not count.
	double lateness() const
	{
		double first = 0.0;
		double second = 0.0;
		int const n = (m_count < cs_samples) ? m_count : static_cast<int>(cs_samples);
		for (int i = 0; i < n; ++i)
		{
			if (m_late[i] > first) { second = first; first = m_late[i]; }
			else if (m_late[i] > second) second = m_late[i];
		}
		return second;
	}

	bool isCoarse() const { return lateness() > cs_coarse; }
	bool isRaised() const { return m_raised; }

private:

	enum { cs_samples = 16, cs_startWaits = 4 };

	static double const cs_slack;
	static double const cs_minimumNap;
	static double const cs_maxSpin;
	static double const cs_coarse;

	void nap(double const milliseconds)
	{
		double const before = m_ops.now();
		m_ops.nap(milliseconds);
		double const late = m_ops.now() - before - milliseconds;
		m_late[m_count % cs_samples] = (late > 0.0) ? late : 0.0;   // woken early: not late
		if (++m_count >= 2 * cs_samples)
			m_count -= cs_samples;
	}

	void check()
	{
		if (!m_raised && isCoarse())
		{
			m_raised = true;
			m_ops.raise();
			m_count = 0;   // measure again with help
		}
	}

	Ops    m_ops;
	double m_late[cs_samples];
	int    m_count;
	bool   m_raised;
	double m_debt;
};

template <class Ops> double const FrameWait<Ops>::cs_slack      = 0.15;
template <class Ops> double const FrameWait<Ops>::cs_minimumNap = 0.5;
template <class Ops> double const FrameWait<Ops>::cs_maxSpin    = 5.0;
template <class Ops> double const FrameWait<Ops>::cs_coarse     = 4.0;

// ======================================================================

#endif
