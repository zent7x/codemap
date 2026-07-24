import os
import sys
def build(src="src", out="dist"):
    for root, _, files in os.walk(src):
        for f in files:
            print(os.path.join(root, f))
if __name__ == "__main__":
    build()
