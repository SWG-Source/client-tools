#ifndef INCLUDED_WasmAdmission_H
#define INCLUDED_WasmAdmission_H

namespace WasmAdmission
{
	// Close the one-shot transport before native startup. A rejected
	// requirement is never equivalent to an unconfigured launch.
	bool seal();
	bool verify(unsigned installedSkuBits);
}

#endif
