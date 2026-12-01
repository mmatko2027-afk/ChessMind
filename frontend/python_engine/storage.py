"""
ChessMind Persistent Storage in Pure Python
"""

import os
import json
from typing import Dict, Any, List, Optional

STORE_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'chessmind_python_store.json')

class PythonStore:
    def __init__(self, filepath: str = STORE_PATH):
        self.filepath = os.path.abspath(filepath)
        self.data = {"users": {}, "games": [], "audit_logs": []}
        self.load()

    def load(self):
        try:
            if os.path.exists(self.filepath):
                with open(self.filepath, 'r', encoding='utf-8') as f:
                    self.data = json.load(f)
        except Exception:
            self.data = {"users": {}, "games": [], "audit_logs": []}

    def save(self):
        try:
            os.makedirs(os.path.dirname(self.filepath), exist_ok=True)
            with open(self.filepath, 'w', encoding='utf-8') as f:
                json.dump(self.data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    def get_user(self, user_id: str) -> Optional[Dict[str, Any]]:
        return self.data["users"].get(user_id)

    def upsert_user(self, user: Dict[str, Any]) -> Dict[str, Any]:
        self.data["users"][user["user_id"]] = user
        self.save()
        return user

    def add_game(self, game: Dict[str, Any]):
        self.data["games"].insert(0, game)
        self.save()

    def list_games(self) -> List[Dict[str, Any]]:
        return self.data["games"]

python_store = PythonStore()
