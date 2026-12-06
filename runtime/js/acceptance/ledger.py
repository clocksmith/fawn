"""Build and inspect the independent frontend acceptance ledger from the Fawn checkout."""

import argparse
from hashlib import sha256
from html.parser import HTMLParser
import json
from itertools import product
from io import BytesIO
import tarfile
from pathlib import Path
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CATALOG = HERE / "inventory.json"
W3C = {
    "webgpu": (
        "https://www.w3.org/TR/2026/CRD-webgpu-20261116/",
        "ddc88a718266aa01246be2b78f8d5173330cb4a00d27062c1ec49e0127e0eb34",
    ),
    "wgsl": (
        "https://www.w3.org/TR/2026/CRD-WGSL-20261128/",
        "a7b57bb37bf4912512211e1ee26b8c829a1a42f3c9f45b0970d61f5cf115f079",
    ),
}
CHROMIUM = "493912937aec092fa95f4cfb002d2673d4b9f9e5"
WPT_IDL = "third_party/blink/web_tests/external/wpt/interfaces/webgpu.idl"
BLINK_DIR = "third_party/blink/renderer/modules/webgpu"
BLINK_TREE = "a0c3d9ca57c5e02a5a2e0e37de674a942b8d6267"
WPT_BLOB = "2a7582e5dc55291ceae21eba30eb462779849e12"
VENDORED_CTS = "f08551b0fc4d6cfa5ba582a0235b571aa363102d"
CTS_FILES_HASH = "cb565080a3a089920607246b5cddebf602ca3798d4bb2e698aaf9c2e95e10c66"
CTS_CONFIG = "config/webgpu-cts-evidence.json"
ABI_CONFIG = "config/webgpu-abi-source.json"
INDEX = "config/webgpu-spec-index.jsonl"
PACKAGE = "packages/doe-gpu/package.json"
PROCEDURES = "runtime/c/native/src/procedures.c"
NATIVE = Path("runtime/c/native")
SYMBOLS = {
    "dropin-exports": "config/dropin_abi.symbols.txt",
    "c-core-exports": str(NATIVE / "EXPORTED_SYMBOLS.txt"),
    "c-extension-exports": str(NATIVE / "EXTENSION_SYMBOLS.txt"),
    "c-legacy-exports": str(NATIVE / "LEGACY_SYMBOLS.txt"),
    "c-shared-exports": str(NATIVE / "SHARED_MEMORY_SYMBOLS.txt"),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def read_json(path):
    return json.loads(path.read_text())


def run(args):
    return subprocess.check_output(args, cwd=ROOT)


class Spec(HTMLParser):
    def __init__(self, data):
        super().__init__()
        self.anchors = set()
        self.at_index = False
        self.in_idl = False
        self.idl = []
        self.feed(data)
        self.close()

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        anchor = values.get("id")
        if tag in ("h2", "h3", "h4", "h5", "h6"):
            self.at_index = anchor == "idl-index"
            if anchor:
                self.anchors.add("section#" + anchor)
        if tag == "dfn" and anchor:
            self.anchors.add("definition#" + anchor)
        if self.at_index and tag == "pre" and "idl" in values.get("class", "").split():
            self.in_idl = True

    def handle_data(self, data):
        if self.in_idl:
            self.idl.append(data)

    def handle_endtag(self, tag):
        if tag == "pre":
            self.in_idl = False


def external_sources(directory):
    domains = {}
    pins = {}
    documents = {}
    for key, (url, expected) in W3C.items():
        data = (directory / f"ledger-{key}.html").read_bytes()
        require(digest(data) == expected, f"{key} W3C snapshot differs from pin")
        spec = Spec(data.decode())
        domains[key + "-spec"] = sorted(spec.anchors)
        documents[key] = spec
        pins[key] = {"url": url, "sha256": expected}
    browser_idl = run(
        ["git", "-C", "browser/chromium/src", "show", f"{CHROMIUM}:{WPT_IDL}"]
    )
    blob = (
        run(["git", "-C", "browser/chromium/src", "rev-parse", f"{CHROMIUM}:{WPT_IDL}"])
        .decode()
        .strip()
    )
    require(blob == WPT_BLOB, "browser IDL blob differs")
    pins["browser-webidl"] = {
        "chromiumRevision": CHROMIUM,
        "path": WPT_IDL,
        "blob": blob,
    }
    browser_repo = ["git", "-C", "browser/chromium/src"]
    tree = run([*browser_repo, "rev-parse", f"{CHROMIUM}:{BLINK_DIR}"]).decode().strip()
    require(tree == BLINK_TREE, "Chromium WebGPU module tree differs")
    archive = run([*browser_repo, "archive", CHROMIUM, BLINK_DIR])
    with tarfile.open(fileobj=BytesIO(archive)) as tar:
        files = [m for m in tar.getmembers() if m.isfile() and m.name.endswith(".idl")]
        require(files, "Chromium WebGPU renderer IDL is empty")
        implementation_idl = b"\n".join(tar.extractfile(m).read() for m in files)
    pins["blink-webidl"] = {
        "chromiumRevision": CHROMIUM,
        "path": BLINK_DIR,
        "tree": tree,
        "files": len(files),
    }
    with tempfile.TemporaryDirectory() as tmp:
        w3c_file, browser_file = Path(tmp) / "w3c.idl", Path(tmp) / "browser.idl"
        w3c_file.write_text("".join(documents["webgpu"].idl))
        browser_file.write_bytes(browser_idl)
        blink_file = Path(tmp) / "blink.idl"
        blink_file.write_bytes(implementation_idl)
        parsed = json.loads(
            run(
                [
                    "node",
                    str(HERE / "extract-types.mjs"),
                    str(w3c_file),
                    str(browser_file),
                    str(blink_file),
                ]
            )
        )
    domains["w3c-webidl"] = parsed["w3c"]
    domains["browser-webidl"] = parsed["browser"]
    domains["blink-webidl"] = parsed["blink"]
    cts = read_json(directory / "ledger-cts.json")
    revision = read_json(ROOT / CTS_CONFIG)["ctsRevision"]
    require(
        cts["sha"] == revision and cts["truncated"] is False,
        "CTS tree is incomplete or has wrong revision",
    )
    tests = [
        (v["path"], v["sha"])
        for v in cts["tree"]
        if v["type"] == "blob"
        and v["path"].startswith("src/webgpu/")
        and v["path"].endswith(".spec.ts")
    ]
    tree_hash = digest(
        "".join(f"{blob} {name}\n" for name, blob in sorted(tests)).encode()
    )
    require(tree_hash == CTS_FILES_HASH, "pinned CTS file/blob set differs")
    domains["cts-release"] = sorted(
        "webgpu:" + name[len("src/webgpu/") : -len(".spec.ts")].replace("/", ",") + ":*"
        for name, _ in tests
    )
    pins["cts-release"] = {
        "revision": revision,
        "suiteFileSetSha256": tree_hash,
        "url": f"https://api.github.com/repos/gpuweb/cts/git/trees/{revision}?recursive=1",
    }
    cts_repo = read_json(ROOT / CTS_CONFIG)["ctsSource"]
    listing = run(
        [
            "git",
            "-C",
            cts_repo,
            "ls-tree",
            "-r",
            "--name-only",
            VENDORED_CTS,
            "src/webgpu",
        ]
    )
    domains["cts-diagnostic"] = sorted(
        "webgpu:" + name[len("src/webgpu/") : -len(".spec.ts")].replace("/", ",") + ":*"
        for name in listing.decode().splitlines()
        if name.endswith(".spec.ts")
    )
    pins["cts-diagnostic"] = {
        "revision": VENDORED_CTS,
        "path": cts_repo,
        "scope": "development comparison",
    }
    return domains, pins, parsed["package"]


def c_declarations(header):
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", header, flags=re.S)
    functions = set(re.findall(r"^WGPU_EXPORT[^;]+?\b(wgpu\w+)\s*\(", source, re.M))
    proc_types = set(re.findall(r"\(\*(WGPUProc\w+)\)\s*\(", source))
    require(
        {"wgpu" + name[len("WGPUProc") :] for name in proc_types} == functions,
        "C header export/proc typedef sets differ",
    )
    types = set(
        re.findall(
            r"\b(WGPU\w+)\s*(?:WGPU_(?:OBJECT|STRUCTURE|ENUM)_ATTRIBUTE)?\s*;", source
        )
    )
    types.update(re.findall(r"\(\*(WGPU\w+Callback)\)", source))
    records = set()
    for name, body in re.findall(r"typedef struct (WGPU\w+)\s*\{(.*?)\}", source, re.S):
        for decl in body.split(";"):
            if decl.strip():
                match = re.search(r"(\w+)\s*(?:\[[^\]]*\])?\s*$", decl)
                require(match, f"unrecognized field in {name}: {decl}")
                records.add(name + "." + match[1])
    values = set(re.findall(r"\b(WGPU\w+_\w+)\s*=", source))
    values.update(re.findall(r"^#define\s+(WGPU_\w+)", source, re.M))
    return {
        "c-header-functions": sorted(functions),
        "c-header-proc-types": sorted(proc_types),
        "c-header-types": sorted(types),
        "c-header-fields": sorted(records),
        "c-header-values": sorted(values),
    }


def local_sources(package):
    abi = read_json(ROOT / ABI_CONFIG)["source"]
    header = (ROOT / abi["path"]).read_bytes()
    require(digest(header) == abi["sha256"], "vendored header differs from pin")
    domains = c_declarations(header.decode())
    for key, path in SYMBOLS.items():
        domains[key] = sorted(
            {
                line.split("#")[0].strip()
                for line in (ROOT / path).read_text().splitlines()
            }
            - {""}
        )
    declaration = re.search(
        r"static\s+const\s+native_procedure\s+procedures\[\]\s*=\s*\{(.*?)\};",
        (ROOT / PROCEDURES).read_text(),
        re.S,
    )
    require(declaration, "missing native procedure table")
    row = re.compile(r'\s*\{\s*"(\w+)"\s*,\s*\(WGPUProc\)\s*(\w+)\s*\}\s*,?')
    body = declaration[1]
    table = row.findall(body)
    require(
        table
        and not row.sub("", body).strip()
        and all(name == func for name, func in table),
        "unrecognized procedure binding",
    )
    domains["c-procedure-table"] = sorted({name for name, _ in table})
    indexed = [json.loads(row) for row in (ROOT / INDEX).read_text().splitlines()]
    domains["configured-types"] = sorted(
        {
            f"{row['kind']} {row.get('parent', '') + '.' if 'parent' in row else ''}{row['name']}"
            for row in indexed
            if row["kind"] != "header"
        }
    )
    domains["package-types"] = package["rows"]
    paths = {
        abi["path"],
        ABI_CONFIG,
        INDEX,
        CTS_CONFIG,
        PACKAGE,
        PROCEDURES,
        *SYMBOLS.values(),
        *package["inputs"],
    }
    digests = {path: digest((ROOT / path).read_bytes()) for path in sorted(paths)}
    return domains, digests


def domain_hash(domains):
    canonical = json.dumps(
        domains, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return digest(canonical.encode())


def generate(directory):
    if directory:
        upstream, pins, package = external_sources(directory)
    else:
        cached = read_json(CATALOG)
        require(
            domain_hash(cached["domains"]) == cached["domainSha256"],
            "cached inventory is damaged; rebuild from pinned sources",
        )
        pins = cached["upstreamSources"]
        upstream = {
            domain: cached["domains"][domain]
            for domain in (
                "webgpu-spec",
                "wgsl-spec",
                "w3c-webidl",
                "browser-webidl",
                "blink-webidl",
                "cts-release",
                "cts-diagnostic",
            )
        }
        package = json.loads(run(["node", str(HERE / "extract-types.mjs")]))["package"]
    local, inputs = local_sources(package)
    domains = dict(sorted((upstream | local).items()))
    return {
        "format": 1,
        "upstreamSources": pins,
        "localSourceSha256": inputs,
        "domainSha256": domain_hash(domains),
        "domains": domains,
    }


def tuples(evidence):
    axes = evidence["axes"]
    return {
        "/".join(parts)
        for parts in product(axes["hosts"], axes["platforms"], axes["backends"])
    } | set(evidence["nonExecutionContexts"])


def release_sweep_rows(catalog, evidence):
    by_query = {}
    for source in evidence.get("releaseSweeps", []):
        target = source["tuple"]
        require(target in tuples(evidence), "unknown CTS sweep tuple")
        raw = (HERE / source["file"]).read_bytes()
        require(digest(raw) == source["sha256"], "CTS sweep receipt hash differs")
        receipt = json.loads(raw)
        identity = receipt["identity"]
        platform = {"darwin": "macos", "win32": "windows"}.get(identity["platform"], identity["platform"])
        inferred = f"{receipt['host']}/{platform}-{identity['arch']}/{receipt['backend']}-{receipt['adapterType']}"
        require(inferred == target and identity["provider"] == "doe-js", "CTS sweep identity differs")
        require(identity["adapter"]["adapterType"] == receipt["adapterType"], "CTS adapter type differs")
        require(
            bool(re.fullmatch(r"[a-f0-9]{64}", identity["abiSha256"])),
            "missing CTS native ABI digest",
        )
        require(
            receipt["ctsRevision"] == catalog["upstreamSources"]["cts-release"]["revision"],
            "CTS sweep source revision differs",
        )
        require(
            [row["query"] for row in receipt["suites"]] == catalog["domains"]["cts-release"],
            "CTS sweep queries differ from the pinned suite file inventory",
        )
        for run in [receipt, *receipt.get("rechecks", [])]:
            if run is not receipt:
                timed_out = {row["query"] for row in receipt["suites"] if row["status"] == "timeout"}
                queries = [row["query"] for row in run["suites"]]
                require(set(queries) == timed_out and len(queries) == len(timed_out),
                        "timeout recheck must cover each previously timed-out suite")
            for row in run["suites"]:
                status = row["status"]
                if status in ("passed", "incomplete"):
                    counts = [row[k] for k in ("passed", "warnings", "skips", "failures")]
                    require(
                        all(type(n) is int and n >= 0 for n in counts) and sum(counts),
                        "invalid CTS counts",
                    )
                    clean = row["code"] == 0 and counts[0] == sum(counts)
                    require(clean == (status == "passed"), "CTS suite status differs from counts")
                else:
                    require(
                        status in ("timeout", "signal", "no-summary", "invalid-summary", "launch-error"),
                        "unknown CTS suite status",
                    )
                by_query.setdefault(row["query"], []).append({"tuple": target, "timeoutMs": run["timeout"], **row})
    return by_query


def validate(catalog, evidence):
    require(catalog["format"] == 1, "unrecognized inventory format")
    require(
        domain_hash(catalog["domains"]) == catalog["domainSha256"],
        "inventory content differs from generated hash",
    )
    for name, expected in catalog["localSourceSha256"].items():
        require(
            digest((ROOT / name).read_bytes()) == expected,
            f"{name} changed; run --refresh-local",
        )
    for key, (url, checksum) in W3C.items():
        require(
            catalog["upstreamSources"][key] == {"url": url, "sha256": checksum},
            f"{key} pin differs",
        )
    require(
        catalog["upstreamSources"]["cts-release"]["revision"]
        == read_json(ROOT / CTS_CONFIG)["ctsRevision"],
        "release CTS pin changed",
    )
    require(
        evidence["defaultAcceptance"] == "open", "unobserved entries must remain open"
    )
    require(
        len({p["id"] for p in evidence["observations"]})
        == len(evidence["observations"]),
        "duplicate observation ID",
    )
    groups = catalog["domains"]
    for domain, rows in groups.items():
        require(
            rows and sorted(set(rows)) == rows,
            f"{domain}: missing, unsorted or duplicate rows",
        )
    for proof in evidence["observations"]:
        for ref in proof["files"]:
            require((ROOT / ref).is_file(), f"missing evidence {ref}")
        require(
            proof["outcome"] in ("exercised-subset", "blocked", "diagnostic"),
            "unknown outcome",
        )
        for name in proof["entries"]:
            domain, entry = name.split("/", 1)
            require(
                entry in groups[domain],
                f"{proof['id']}: unknown inventory entry {name}",
            )
        require(
            proof["tuples"] and all(t in tuples(evidence) for t in proof["tuples"]),
            "unknown tuple",
        )

        cts_domains = {
            key.split("/", 1)[0] for key in proof["entries"] if key.startswith("cts-")
        }
        for domain in cts_domains:
            result = proof["result"]
            require(
                result["ctsRevision"] == catalog["upstreamSources"][domain]["revision"],
                "CTS observation revision differs from its source domain",
            )
            queries = [domain + "/" + r["query"] for r in result["suites"]]
            require(
                len(queries) == len(set(queries))
                and set(queries)
                == {key for key in proof["entries"] if key.startswith(domain + "/")},
                "CTS suite evidence and inventory rows differ",
            )
            require(
                sum(r["passed"] for r in result["suites"]) == result["passed"],
                "CTS passed total differs from suites",
            )

    observed = {p["id"]: p for p in evidence["observations"]}
    keys = set()
    for closed in evidence["accepted"]:
        key = (closed["entry"], closed["tuple"])
        require(key not in keys, "duplicate acceptance")
        keys.add(key)
        require(
            closed["tuple"] not in evidence["nonExecutionContexts"],
            "an offline result cannot accept a host/backend tuple",
        )
        proof = observed.get(closed["observation"])
        require(
            proof
            and proof["outcome"] == "exercised-subset"
            and closed["entry"] in proof["entries"]
            and closed["tuple"] in proof["tuples"],
            "acceptance has no matching executed entry and tuple",
        )
        require(
            closed["scope"] and (ROOT / closed["receipt"]).is_file(),
            "acceptance requires an exact scope and retained receipt",
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--refresh",
        type=Path,
        metavar="SOURCE_DIR",
        help="rebuild from both W3C HTML snapshots, pinned CTS tree, Chromium and Fawn sources",
    )
    mode.add_argument(
        "--compare",
        type=Path,
        metavar="SOURCE_DIR",
        help="rebuild in memory and compare every entry with the stored inventory",
    )
    mode.add_argument(
        "--tuples",
        action="store_true",
        help="enumerate host/platform/backend acceptance, including combinations without a provider",
    )
    mode.add_argument(
        "--refresh-local",
        action="store_true",
        help="rebuild local ABI and package domains, preserving pinned upstream inventories",
    )
    mode.add_argument(
        "--find", metavar="TEXT", help="show matching obligations and scoped evidence"
    )
    parser.add_argument("--domain", help="restrict query to a single source domain")
    parser.add_argument(
        "--tuple", help="restrict observations, e.g. bun/macos-arm64/vulkan-software"
    )
    args = parser.parse_args()
    evidence = read_json(HERE / "observations.json")
    updating = args.refresh or args.refresh_local
    catalog = generate(args.refresh) if updating else read_json(CATALOG)
    validate(catalog, evidence)
    sweep_rows = release_sweep_rows(catalog, evidence)
    if args.compare:
        require(generate(args.compare) == catalog, "regenerated inventory differs")
    if args.tuple:
        require(args.tuple in tuples(evidence), f"unknown tuple {args.tuple}")
    accepted = {(r["entry"], r["tuple"]): r for r in evidence["accepted"]}
    if args.tuples:
        for target in sorted(tuples(evidence)):
            refs = [p["id"] for p in evidence["observations"] if target in p["tuples"]]
            print(
                json.dumps(
                    {
                        "tuple": target,
                        "defaultAcceptance": "open",
                        "acceptedEntries": [
                            entry for entry, t in accepted if t == target
                        ],
                        "observations": refs,
                    }
                )
            )
        return
    if updating:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf8", dir=HERE, delete=False
        ) as output:
            staged = Path(output.name)
            output.write(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n")
        staged.chmod(0o644)
        staged.replace(CATALOG)
    if args.domain:
        require(args.domain in catalog["domains"], f"unknown domain {args.domain}")
    if args.find is not None or args.domain:
        needle = (args.find or "").casefold()
        for domain, rows in catalog["domains"].items():
            if args.domain and args.domain != domain:
                continue
            for row in rows:
                key = domain + "/" + row
                if needle not in key.casefold():
                    continue
                proofs = [
                    p["id"]
                    for p in evidence["observations"]
                    if key in p["entries"]
                    and (not args.tuple or args.tuple in p["tuples"])
                ]
                print(
                    json.dumps(
                        {
                            "entry": key,
                            "tuple": args.tuple,
                            "acceptance": "accepted"
                            if (key, args.tuple) in accepted
                            else "open",
                            "acceptances": [
                                record
                                for (entry, t), record in accepted.items()
                                if entry == key and (not args.tuple or args.tuple == t)
                            ],
                            "observations": proofs,
                            **({"sweepResults": [
                                result for result in sweep_rows.get(row, [])
                                if not args.tuple or args.tuple == result["tuple"]
                            ]} if domain == "cts-release" else {}),
                        }
                    )
                )
    else:
        print(
            json.dumps(
                {
                    "acceptance": "open",
                    "inventory": {k: len(v) for k, v in catalog["domains"].items()},
                    "boundedObservations": len(evidence["observations"]),
                    "acceptedEntryTuples": len(accepted),
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
