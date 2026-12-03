#!/usr/bin/env python3
"""Validate fixtures against schemas and sanity-check the scaffold (JSON parses, frontmatter, referenced paths).
Needs: pip install jsonschema pyyaml"""
import json, re, sys
from pathlib import Path
import yaml
from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parent.parent
errors = []

def load(p): return json.loads((ROOT / p).read_text())

pairs = [
    ("fixtures/impact-analysis.sample.json", "schemas/impact-analysis.schema.json"),
    ("fixtures/job-report.sample.json", "schemas/job-report.schema.json"),
]
for fx, sc in pairs:
    v = Draft202012Validator(load(sc), format_checker=FormatChecker())
    for e in sorted(v.iter_errors(load(fx)), key=lambda e: list(e.path)):
        errors.append(f"{fx}: {'/'.join(map(str, e.path))}: {e.message}")

# Negative test: a 'yes' impact without evidence must be rejected
bad = load("fixtures/impact-analysis.sample.json")
bad["impacts"][0]["evidence"] = []
if not list(Draft202012Validator(load("schemas/impact-analysis.schema.json")).iter_errors(bad)):
    errors.append("schema should reject mobile_impact=yes with empty evidence")

# JSON files parse
for p in ROOT.rglob("*.json"):
    if "node_modules" in p.parts: continue
    try: json.loads(p.read_text())
    except Exception as e: errors.append(f"{p.relative_to(ROOT)}: invalid JSON: {e}")

# YAML config parses
for p in (ROOT / "config").glob("*.yaml"):
    try: yaml.safe_load(p.read_text())
    except Exception as e: errors.append(f"{p.relative_to(ROOT)}: invalid YAML: {e}")

# Frontmatter on agents / skills / commands / memory notes
fm = re.compile(r"\A---\n(.*?)\n---\n", re.S)
def check_fm(p, required):
    m = fm.match(p.read_text())
    if not m: errors.append(f"{p.relative_to(ROOT)}: missing frontmatter"); return
    try: d = yaml.safe_load(m.group(1)) or {}
    except Exception as e: errors.append(f"{p.relative_to(ROOT)}: bad frontmatter: {e}"); return
    for k in required:
        if not d.get(k): errors.append(f"{p.relative_to(ROOT)}: frontmatter missing '{k}'")
    return d

for base in (ROOT / ".claude", ROOT / "runtime/.claude"):
    for p in (base / "agents").glob("*.md"):
        d = check_fm(p, ["name", "description"])
        if d and d.get("name") != p.stem: errors.append(f"{p.relative_to(ROOT)}: name != filename")
    for p in (base / "skills").glob("*/SKILL.md"):
        d = check_fm(p, ["name", "description"])
        if d and d.get("name") != p.parent.name: errors.append(f"{p.relative_to(ROOT)}: name != folder")
for p in (ROOT / ".claude/commands").glob("*.md"): check_fm(p, ["description"])
for p in (ROOT / "memory").rglob("*.md"):
    if p.name == "README.md": continue
    d = check_fm(p, ["status", "source", "updated"])
    if d and d.get("status") not in ("confirmed", "inferred", "needs-human"):
        errors.append(f"{p.relative_to(ROOT)}: bad status")

USER_CREATED = {"config/agent.config.yaml"}
# Backticked relative paths in docs must exist (only obvious repo-relative ones)
pat = re.compile(r"`((?:docs|schemas|fixtures|runtime|config|checklists|memory|scripts)/[A-Za-z0-9_./-]+\.[a-z]+)`")
for p in list(ROOT.glob("*.md")) + list((ROOT / "docs").glob("*.md")) + list((ROOT / "checklists").glob("*.md")):
    for m in pat.finditer(p.read_text()):
        ref = m.group(1)
        if "<" in ref or "*" in ref: continue
        if ref in USER_CREATED: continue  # created by the operator from the *.example file, never committed
        if not (ROOT / ref).exists():
            errors.append(f"{p.relative_to(ROOT)}: references missing path {ref}")

# No obvious secrets
secret = re.compile(r"(ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|\b\d{8,}:[A-Za-z0-9_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)")
for p in ROOT.rglob("*"):
    if p.is_file() and p.suffix in {".md", ".json", ".yaml", ".yml", ".py", ".example", ".txt"} and secret.search(p.read_text(errors="ignore")):
        errors.append(f"{p.relative_to(ROOT)}: looks like a secret")

if errors:
    print("FAIL"); [print(" -", e) for e in errors]; sys.exit(1)
print("OK: fixtures, schemas, frontmatter, config, paths, secret scan")
