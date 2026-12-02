"""Summarize the tier-1 pilot: MCPMark (local), Terminal-Bench 2.1, SWE-bench Verified.
Paired by task; separates trials where frugal changed tool output from ones where it didn't."""
import collections, glob, json, os, statistics as st, sys

D = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/frugal-bench-data")
out = {}

def harbor(prefix):
    res = collections.defaultdict(dict)
    for j in glob.glob(f"{D}/jobs/{os.environ.get("JOB_PREFIX", "")}{prefix}-*"):
        _, model, variant = os.path.basename(j)[len(os.environ.get("JOB_PREFIX", "")):].split("-", 2)
        for f in glob.glob(f"{j}/*/*__*/result.json"):
            d = json.load(open(f)); a = d.get("agent_result") or {}; vr = d.get("verifier_result") or {}
            rew = (vr.get("rewards") or {}).get("reward", vr.get("reward"))
            tdir = os.path.dirname(f)
            calls = 0
            p = f"{tdir}/agent/frugal-hook-calls.log"
            if os.path.exists(p): calls = sum(1 for _ in open(p))
            changed = []
            mp = f"{tdir}/agent/frugal-data/frugal/metrics.jsonl"
            if os.path.exists(mp): changed = [json.loads(l) for l in open(mp) if l.strip()]
            task = (d.get("task_name") or os.path.basename(tdir).rsplit("__", 1)[0]).split("/")[-1]
            res[(model, variant)][task] = dict(
                solved=bool(rew and rew >= 1), cost=a.get("cost_usd") or 0,
                tokens=(a.get("n_input_tokens") or 0) + (a.get("n_output_tokens") or 0),
                error=bool(d.get("exception_info")), calls=calls,
                bytes_in=sum(c.get("bytesIn", 0) for c in changed), bytes_out=sum(c.get("bytesOut", 0) for c in changed),
                n_changed=len(changed))
    return res

def mcpmark():
    res = collections.defaultdict(dict)
    for f in glob.glob(f"{D}/mcpmark/results/{os.environ.get("RUN_PREFIX", "pilot")}-*/*/run-1/*/meta.json"):
        _, model, variant = f.split("/results/")[1].split("/")[0].split("-", 2)
        d = json.load(open(f)); tu = d.get("token_usage") or {}
        svc = f.split("/")[-4].split("__")[1]
        res[(model, variant)][f"{svc}/{d['task_name']}"] = dict(
            solved=bool(d["execution_result"].get("success")), cost=tu.get("cost_usd") or 0,
            tokens=tu.get("total_tokens") or 0, error=False)
    return res

def table(name, res, variants):
    print(f"\n### {name}")
    for model in ("sonnet", "opus"):
        vs = [v for v in variants if (model, v) in res]
        if not vs: continue
        tasks = sorted(set.intersection(*[set(res[(model, v)]) for v in vs]))
        base = res[(model, "baseline")]
        bc = sum(base[t]["cost"] for t in tasks)
        print(f"{model}: {len(tasks)} paired tasks")
        for v in vs:
            r = res[(model, v)]
            c = sum(r[t]["cost"] for t in tasks); s = sum(r[t]["solved"] for t in tasks); e = sum(r[t]["error"] for t in tasks)
            med = st.median([r[t]["cost"] for t in tasks]) if tasks else 0
            extra = ""
            if "calls" in next(iter(r.values()), {}) and v == "frugal":
                ch = [t for t in tasks if r[t]["n_changed"]]
                extra = f" | hook calls {sum(r[t]['calls'] for t in tasks)}, outputs changed in {len(ch)} tasks ({sum(r[t]['n_changed'] for t in tasks)} outputs, {sum(r[t]['bytes_in'] for t in tasks)//1024}KB→{sum(r[t]['bytes_out'] for t in tasks)//1024}KB)"
            print(f"  {v:<15} solved {s:>2}/{len(tasks)}  errors {e}  cost ${c:7.2f} ({((c/bc-1)*100 if bc else 0):+4.0f}%)  median ${med:.3f}{extra}")
        if (model, "frugal") in res:
            f = res[(model, "frugal")]
            flips = [(t, base[t]["solved"], f[t]["solved"]) for t in tasks if base[t]["solved"] != f[t]["solved"]]
            for t, b, fr in flips:
                tag = f" (frugal changed {f[t]['n_changed']} outputs)" if "n_changed" in f[t] else ""
                print(f"     disagreement: {t}: baseline {'✓' if b else '✗'} / frugal {'✓' if fr else '✗'}{tag}")
    out[name] = {f"{m}/{v}": r for (m, v), r in res.items()}

table("MCPMark (local: filesystem + postgres)", mcpmark(), ["baseline", "frugal", "caveman", "frugal-caveman"])
table("Terminal-Bench 2.1", harbor("tb"), ["baseline", "frugal"])
table("SWE-bench Verified", harbor("swe"), ["baseline", "frugal"])
json.dump(out, open(f"{D}/pilot-summary.json", "w"), indent=1)
