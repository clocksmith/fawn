#!/usr/bin/env python3
"""Adversarial/negative config-schema validation tests.

For each config/*.json that has a matching *.schema.json (via schema-targets.json),
verify:
  a. The config validates against its schema (positive case).
  b. Removing each required field causes validation failure (negative).
  c. Adding an unknown field causes failure IF additionalProperties=false.
  d. Setting a string field to a number causes failure.

Run: python3 -m unittest bench.tests.test_config_schemas
"""

from __future__ import annotations

import copy
import unittest
from collections import Counter
from functools import cache
from pathlib import Path

import jsonschema

from bench.lib.bench_utils import load_json
from bench.lib.config_validation import schema_validator

REPO_ROOT = Path(__file__).resolve().parents[2]


@cache
def validator_for(path: Path) -> jsonschema.Draft202012Validator:
    schema = load_json(path)
    jsonschema.Draft202012Validator.check_schema(schema)
    return schema_validator(path, schema)


def collect_string_field_paths(schema: dict, prefix: str = "") -> list[tuple[str, list[str]]]:
    """Walk a schema and collect JSON-pointer-style paths to string-typed properties.

    Returns a list of (dotted_path, key_chain) pairs for top-level and one-level
    nested string properties that are safe to mutate in tests.
    """
    results: list[tuple[str, list[str]]] = []
    props = schema.get("properties", {})
    for key, prop_schema in props.items():
        full_path = f"{prefix}.{key}" if prefix else key
        resolved = prop_schema
        if resolved.get("type") == "string" or isinstance(resolved.get("const"), str):
            results.append((full_path, full_path.split(".")))
        elif resolved.get("type") == "object" and "properties" in resolved:
            results.extend(collect_string_field_paths(resolved, full_path))
    return results


def has_additional_properties_false(schema: dict) -> bool:
    return schema.get("additionalProperties") is False


def collect_required_fields(schema: dict) -> list[str]:
    return list(schema.get("required", []))


class SchemaTargetEntry:
    """Represents one schema-to-data mapping from schema-targets.json."""

    def __init__(self, schema_path: Path, data_path: Path, is_jsonl: bool = False):
        self.schema_path = schema_path
        self.data_path = data_path
        self.is_jsonl = is_jsonl

    @property
    def label(self) -> str:
        return self.data_path.name


def load_target_records(entry: SchemaTargetEntry) -> list[object]:
    """JSON is one document; JSONL has one document per line."""
    data = load_json(entry.data_path)
    return data if entry.is_jsonl else [data]


def load_targets() -> list[SchemaTargetEntry]:
    targets_path = REPO_ROOT / "config" / "schema-targets.json"
    raw = load_json(targets_path)
    entries: list[SchemaTargetEntry] = []
    for t in raw.get("targets", []):
        schema_rel = t["schema"]
        data_rel = t["data"]
        schema_path = REPO_ROOT / schema_rel
        data_path = REPO_ROOT / data_rel
        if not schema_path.exists():
            continue
        if not data_path.exists():
            continue
        is_jsonl = data_path.suffix == ".jsonl"
        entries.append(SchemaTargetEntry(schema_path, data_path, is_jsonl))
    return entries


# prepack_hash_drift_guard.py compares this file with a recorded hash.
WITHOUT_TITLE = {"doppler-selected-logit-splice-receipt.schema.json"}
COMPOSITION = {"$ref", "oneOf", "anyOf", "allOf"}


def header_problems(schema: dict, name: str) -> list[str]:
    """What STYLE.md asks at the top level of a schema and this one lacks."""
    wanted = [] if name in WITHOUT_TITLE else ["title"]
    if not COMPOSITION & schema.keys():
        wanted.append("type")
        if schema.get("type") == "object":
            wanted.append("additionalProperties")
    problems = [f"{name}: no {key}" for key in wanted if key not in schema]
    if schema.get("$schema") != "https://json-schema.org/draft/2020-12/schema":
        problems.append(f"{name}: not draft 2020-12")
    return problems


class SchemaHeaderTests(unittest.TestCase):
    def test_every_schema_states_its_header(self) -> None:
        paths = sorted((REPO_ROOT / "config").glob("*.schema.json"))
        self.assertGreater(len(paths), 300)
        self.assertEqual([problem for path in paths for problem in header_problems(load_json(path), path.name)], [])

    def test_a_missing_key_is_found(self) -> None:
        good = {"$schema": "https://json-schema.org/draft/2020-12/schema", "title": "A", "type": "object",
                "additionalProperties": True}
        self.assertEqual(header_problems(good, "a"), [])
        for key in good:
            self.assertEqual(len(header_problems({k: v for k, v in good.items() if k != key}, "a")), 1, key)
        self.assertEqual(len(header_problems({**good, "$schema": "http://json-schema.org/draft-07/schema#"}, "a")), 1)


class ConfigSchemaFuzzTests(unittest.TestCase):
    """Test suite generated dynamically per schema-target pair."""


def _make_positive_test(entry: SchemaTargetEntry):
    """Factory: config validates against its schema."""

    def test(self: unittest.TestCase) -> None:
        records = load_target_records(entry)
        self.assertGreater(len(records), 0, f"{entry.label}: file is empty")
        for i, record in enumerate(records):
            try:
                validator_for(entry.schema_path).validate(record)
            except jsonschema.ValidationError as exc:
                self.fail(
                    f"{entry.label} record {i}: positive validation failed: "
                    f"{exc.message}"
                )

    return test


def _make_missing_required_test(entry: SchemaTargetEntry):
    """Factory: removing each required field causes validation failure."""

    def test(self: unittest.TestCase) -> None:
        schema = load_json(entry.schema_path)
        required = collect_required_fields(schema)
        if not required:
            self.skipTest(f"{entry.label}: schema has no required fields")
            return

        records = load_target_records(entry)
        if not records:
            self.skipTest(f"{entry.label}: file is empty")
            return
        data = records[0]

        if not isinstance(data, dict):
            self.skipTest(f"{entry.label}: top-level value is not an object")
            return

        for field in required:
            if field not in data:
                continue
            mutated = copy.deepcopy(data)
            del mutated[field]
            with self.assertRaises(
                jsonschema.ValidationError,
                msg=f"{entry.label}: removing required field '{field}' should fail validation",
            ):
                validator_for(entry.schema_path).validate(mutated)

    return test


def _make_additional_properties_test(entry: SchemaTargetEntry):
    """Factory: adding unknown field causes failure when additionalProperties=false."""

    def test(self: unittest.TestCase) -> None:
        schema = load_json(entry.schema_path)
        if not has_additional_properties_false(schema):
            self.skipTest(f"{entry.label}: additionalProperties is not false at top level")
            return

        records = load_target_records(entry)
        if not records:
            self.skipTest(f"{entry.label}: file is empty")
            return
        data = records[0]

        if not isinstance(data, dict):
            self.skipTest(f"{entry.label}: top-level value is not an object")
            return

        mutated = copy.deepcopy(data)
        mutated["__fawn_adversarial_unknown_field__"] = "bad"
        with self.assertRaises(
            jsonschema.ValidationError,
            msg=f"{entry.label}: adding unknown field should fail with additionalProperties=false",
        ):
            validator_for(entry.schema_path).validate(mutated)

    return test


def _make_type_mismatch_test(entry: SchemaTargetEntry):
    """Factory: setting a string field to a number causes failure."""

    def test(self: unittest.TestCase) -> None:
        schema = load_json(entry.schema_path)
        string_paths = collect_string_field_paths(schema)
        if not string_paths:
            self.skipTest(f"{entry.label}: no string properties found in schema")
            return

        records = load_target_records(entry)
        if not records:
            self.skipTest(f"{entry.label}: file is empty")
            return
        data = records[0]

        if not isinstance(data, dict):
            self.skipTest(f"{entry.label}: top-level value is not an object")
            return

        tested_any = False
        for dotted_path, key_chain in string_paths:
            mutated = copy.deepcopy(data)
            target = mutated
            reachable = True
            for key in key_chain[:-1]:
                if isinstance(target, dict) and key in target:
                    target = target[key]
                else:
                    reachable = False
                    break
            if not reachable or not isinstance(target, dict):
                continue
            final_key = key_chain[-1]
            if final_key not in target:
                continue
            if not isinstance(target[final_key], str):
                continue

            target[final_key] = 99999
            tested_any = True
            try:
                validator_for(entry.schema_path).validate(mutated)
                self.fail(
                    f"{entry.label}: setting string field '{dotted_path}' to a number "
                    "should have caused validation failure"
                )
            except jsonschema.ValidationError:
                pass

        if not tested_any:
            self.skipTest(f"{entry.label}: no reachable string fields in data to mutate")

    return test


def _register_tests() -> None:
    """Dynamically add test methods for each schema-target entry."""
    targets = load_targets()
    stems = Counter(entry.data_path.stem for entry in targets)
    for entry in targets:
        name = entry.data_path.stem
        if stems[name] > 1:
            name = f"{entry.data_path.relative_to(REPO_ROOT)}__{entry.schema_path.stem}"
        safe_name = name.replace("-", "_").replace(".", "_").replace("/", "__")

        setattr(
            ConfigSchemaFuzzTests,
            f"test_positive__{safe_name}",
            _make_positive_test(entry),
        )
        setattr(
            ConfigSchemaFuzzTests,
            f"test_missing_required__{safe_name}",
            _make_missing_required_test(entry),
        )
        setattr(
            ConfigSchemaFuzzTests,
            f"test_additional_properties__{safe_name}",
            _make_additional_properties_test(entry),
        )
        setattr(
            ConfigSchemaFuzzTests,
            f"test_type_mismatch__{safe_name}",
            _make_type_mismatch_test(entry),
        )


_register_tests()


if __name__ == "__main__":
    unittest.main(verbosity=2)
