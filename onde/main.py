"""Compat : le serveur est désormais dans le paquet `loom`.

Ce fichier existe pour que l'updater des anciennes versions (qui cherche
`onde/main.py` dans le zip) reconnaisse le nouveau format ; lancer le serveur
se fait par `python -m onde` (shim) ou `python -m loom`.
"""
import runpy

runpy.run_module("loom", run_name="__main__")
