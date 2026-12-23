# SPDX-License-Identifier: MIT
"""Compile generated HLSL with DXC when DXC names its executable; no GPU runs."""
import os
import subprocess

DXC = os.environ.get("DXC")
PROFILES = {"compute": "cs_6_6", "vertex": "vs_6_6", "fragment": "ps_6_6"}


def compile_hlsl(path, stage="compute", entry="main", index=0):
    """The arguments the D3D12 backend uses, for the module's entry `index`. Returns whether DXC ran."""
    if not DXC:
        return False
    text = path.read_text()
    command = [DXC, "-T", PROFILES[stage], "-E", entry, "-HV", "2021", "-Ges", "-WX", "-Gis",
               "-D", f"DOE_HLSL_ENTRY={index}", str(path)]
    if "16_t" in text:
        command.append("-enable-16bit-types")
    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 0, f"{path}:\n{result.stderr}\n{text}"
    return True
