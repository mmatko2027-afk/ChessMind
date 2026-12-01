"""
ChessMind Python HTTP Server using Standard Library
Exposes REST API endpoints for authentication, games, engine evaluation, and AI coach.
"""

import http.server
import socketserver
import json
import urllib.parse
from typing import Dict, Any
from engine import PythonChessEngine
from storage import python_store

PORT = 8001

class ChessMindPythonHandler(http.server.BaseHTTPRequestHandler):
    def _send_json(self, data: Any, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == '/health' or path == '/api/health':
            self._send_json({
                "status": "ok",
                "runtime": "python-3.11",
                "chess_engine": "python-chessmind-engine",
                "storage": "python-json-store"
            })
        elif path == '/api/auth/me':
            self._send_json({
                "authenticated": True,
                "user": {
                    "user_id": "usr-python-admin",
                    "username": "Марина (Python)",
                    "email": "chess.m.m.mind@gmail.com",
                    "role": "admin",
                    "is_admin": True,
                    "auth_provider": "google",
                    "email_verified": True,
                    "adaptive_elo": 1500,
                    "games_played": 5,
                    "wins": 4,
                    "losses": 1,
                    "draws": 0,
                    "xp": 450,
                    "xp_level": 3,
                    "win_streak": 3,
                    "best_win_streak": 3,
                    "recommended_level": "intermediate"
                }
            })
        elif path == '/api/games/history':
            self._send_json({"games": python_store.list_games()})
        else:
            self._send_json({"error": "Not Found"}, 404)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        content_len = int(self.headers.get('Content-Length', 0))
        body = {}
        if content_len > 0:
            try:
                body = json.loads(self.rfile.read(content_len).decode('utf-8'))
            except Exception:
                body = {}

        if path == '/api/games':
            level = body.get('level', 'beginner')
            playstyle = body.get('playstyle', 'balanced')
            engine = PythonChessEngine(level=level, playstyle=playstyle)
            move_res = engine.select_move("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", [])
            
            game = {
                "game_id": f"game-py-{random_id()}",
                "level": level,
                "playstyle": playstyle,
                "status": "active",
                "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "current_turn": "white",
                "player_color": "white",
                "moves": [],
                "captured": {"white": [], "black": []},
                "starter_note": f"Python Engine ({level}) запущено успішно.",
                "engine_label": move_res["engine_label"]
            }
            python_store.add_game(game)
            self._send_json(game)
        elif path == '/api/coach/explain':
            self._send_json({
                "answer": "Python AI Тренер: Позиція рівна. Контролюйте центральні поля.",
                "suggestion": "Зіграйте e2e4 або d2d4.",
                "has_enough_data": True,
                "missing_information": [],
                "provider": "python-engine",
                "model": "chessmind-py-model"
            })
        else:
            self._send_json({"error": "Not Found"}, 404)

def random_id():
    import random
    return ''.join(random.choices('abcdef0123456789', k=6))

if __name__ == '__main__':
    with socketserver.TCPServer(("", PORT), ChessMindPythonHandler) as httpd:
        print(f"ChessMind Python backend serving on port {PORT}")
        httpd.serve_forever()
