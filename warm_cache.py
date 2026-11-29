"""Run once before a demo or recording: saves a good Gemini answer for each example prompt,
so the Ops Copilot still answers if the free Gemini tier is busy later.

    python warm_cache.py
"""
import time

import main  # loads .env and the Flagsmith client
from copilot import EXAMPLES, propose

for prompt in EXAMPLES:
    for attempt in range(3):
        try:
            result = propose(prompt, main.flag_matrix)
        except Exception as e:  # noqa: BLE001
            print(f"retrying ({e}): {prompt}")
            time.sleep(4)
            continue
        print(f"{result['source']:>5}  {prompt}")
        break
    else:
        print(f"FAILED  {prompt}")
    time.sleep(3)  # be gentle with the free tier