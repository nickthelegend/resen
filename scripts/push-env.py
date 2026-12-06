# Pushes the runtime env vars to Vercel production without printing any value. MIT (c) 2026 Nivesh Gajengi
import os, subprocess, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
env = {}
for f in [root / ".env", pathlib.Path.home() / ".config/grokbot/anthropic.env"]:
    for line in f.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.split(" #")[0].strip().strip('"').strip("'")
for k in ["ANTHROPIC_API_KEY", "AGENT_ALPHA_KEY", "AGENT_BETA_KEY", "SEPOLIA_RPC"]:
    subprocess.run(["vercel", "env", "rm", k, "production", "--yes"], cwd=root, capture_output=True)
    r = subprocess.run(["vercel", "env", "add", k, "production"], cwd=root, input=env[k], text=True, capture_output=True)
    print("set" if r.returncode == 0 else "FAILED", k)
