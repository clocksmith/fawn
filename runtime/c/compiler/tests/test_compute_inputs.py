# SPDX-License-Identifier: MIT
"""Every compute built-in input, as a parameter and in a structure, on every target."""
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest

from dxc_check import DXC, compile_hlsl

ROOT = Path(__file__).resolve().parents[4]
CLI = os.environ.get("DOE_COMPILER_CLI", str(ROOT / "runtime/c/compiler/build/doe-compiler-c"))
VALIDATOR = os.environ.get("SPIRV_VAL", "spirv-val")
INPUTS = {"global_invocation_id": "vec3u", "local_invocation_id": "vec3u", "workgroup_id": "vec3u",
          "num_workgroups": "vec3u", "local_invocation_index": "u32", "subgroup_size": "u32",
          "subgroup_invocation_id": "u32", "num_subgroups": "u32", "subgroup_id": "u32"}
OUTPUT = "@group(0) @binding(0) var<storage, read_write> data: array<u32>;\n"


def value(name, access):
    return access + ".x" if INPUTS[name] == "vec3u" else access


def shader(parameters, members, read):
    """The entry point reads only the inputs in `read`."""
    names = [*parameters, *members]
    subgroups = "enable subgroups;\n" if any("subgroup" in name for name in names) else ""
    formal = [f"@builtin({name}) p_{name}: {INPUTS[name]}" for name in parameters]
    structure = ""
    if members:
        fields = ", ".join(f"@builtin({name}) {name}: {INPUTS[name]}" for name in members)
        structure = f"struct Input {{ {fields} }}\n"
        formal.append("input: Input")
    reads = [value(name, f"p_{name}" if name in parameters else f"input.{name}") for name in names if name in read]
    return (f"{subgroups}{OUTPUT}{structure}@compute @workgroup_size(4) fn main({', '.join(formal)}) "
            f"{{ data[0] = {' + '.join(reads) or '0u'}; }}")


class ComputeInputs(unittest.TestCase):
    def check(self, source):
        with tempfile.TemporaryDirectory(prefix="doe-compute-inputs-") as temporary:
            path = Path(temporary) / "source.wgsl"
            path.write_text(source)
            for target in ("spirv", "msl", "hlsl"):
                output = Path(temporary) / ("output." + target)
                result = subprocess.run([CLI, "--shader-path", str(path), "--out", str(output), "--target", target],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, f"{target}: {result.stderr}\n{source}")
                if target == "spirv":
                    subprocess.run([VALIDATOR, "--target-env", "vulkan1.1", str(output)], check=True)
                    continue
                text = output.read_text()
                context = text[text.index("struct DoeContext {"):].split("};")[0]
                for field in set(re.findall(r"\bctx\.(input\d+)\b", text)):
                    self.assertRegex(context, rf"\b{field};", f"{target}\n{source}")
                if target == "hlsl":
                    compile_hlsl(output)

    def test_alone(self):
        for name in INPUTS:
            with self.subTest(name=name):
                self.check(shader([name], [], [name]))
                self.check(shader([], [name], [name]))
                self.check(shader([], [name], []))

    def test_beside_another(self):
        for first in INPUTS:
            for second in INPUTS:
                if first == second:
                    continue
                with self.subTest(first=first, second=second):
                    self.check(shader([first], [second], [first, second]))
                    self.check(shader([], [first, second], [second]))

    def test_all_together(self):
        self.check(shader([], list(INPUTS), INPUTS))
        self.check(shader(list(INPUTS), [], INPUTS))


if __name__ == "__main__":
    print("DXC compiles the HLSL" if DXC else "HLSL is only checked as text: set DXC to compile it")
    unittest.main()
