"""`python -m onde` lance désormais Loom (compat Docker/scripts existants)."""
import runpy

runpy.run_module("loom", run_name="__main__")
