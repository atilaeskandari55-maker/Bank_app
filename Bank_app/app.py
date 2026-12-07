import os
import sqlite3
from datetime import datetime, timezone
from functools import wraps

from flask import Flask, g, jsonify, render_template, request, session
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", os.urandom(32).hex())
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

DATABASE = os.path.join(os.path.dirname(__file__), "bank.db")
DEV_CODE = "586392"


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + \
           f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DATABASE)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    with app.app_context():
        db = get_db()
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            balance INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_user_id INTEGER,
            to_user_id INTEGER,
            amount INTEGER NOT NULL,
            type TEXT NOT NULL,
            note TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            FOREIGN KEY(from_user_id) REFERENCES users(id),
            FOREIGN KEY(to_user_id) REFERENCES users(id)
        );
        CREATE INDEX IF NOT EXISTS idx_tx_from ON transactions(from_user_id);
        CREATE INDEX IF NOT EXISTS idx_tx_to ON transactions(to_user_id);
        """)
        db.commit()


def login_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if "user_id" not in session:
            return jsonify({"error": "ابتدا وارد شوید"}), 401
        return f(*args, **kwargs)
    return wrapper


def dev_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not session.get("is_dev"):
            return jsonify({"error": "دسترسی ندارید"}), 403
        return f(*args, **kwargs)
    return wrapper


def valid_username(u):
    return isinstance(u, str) and len(u) >= 3 and u.replace("_", "a").isalnum()


def serialize_tx(t, viewer_id):
    tx = {
        "id": t["id"],
        "type": t["type"],
        "amount": t["amount"],
        "note": t["note"] or "",
        "created_at": t["created_at"],
    }
    if t["type"] == "transfer":
        if t["to_user_id"] == viewer_id:
            tx["direction"] = "in"
            tx["counterpart"] = t["from_username"]
        else:
            tx["direction"] = "out"
            tx["counterpart"] = t["to_username"]
    else:
        tx["direction"] = "in" if t["to_user_id"] == viewer_id else "out"
        tx["counterpart"] = "SYSTEM"
    return tx


# =========================================================
# Static routes
# =========================================================

@app.route("/")
def index():
    return render_template("index.html")


@app.get("/api/session")
def api_session():
    return jsonify({
        "logged_in": "user_id" in session,
        "is_dev": bool(session.get("is_dev")),
    })


# =========================================================
# Auth
# =========================================================

@app.post("/api/register")
def api_register():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip().lower()
    password = data.get("password") or ""

    if not valid_username(username):
        return jsonify({"error": "نام کاربری حداقل ۳ کاراکتر (حروف/عدد/_)"}), 400
    if len(password) < 4:
        return jsonify({"error": "رمز حداقل ۴ کاراکتر"}), 400

    db = get_db()
    if db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
        return jsonify({"error": "این نام کاربری قبلاً گرفته شده"}), 409

    ts = now_iso()
    cur = db.execute(
        "INSERT INTO users(username, password_hash, balance, created_at) VALUES (?,?,?,?)",
        (username, generate_password_hash(password), 0, ts),
    )
    uid = cur.lastrowid
    db.execute(
        "INSERT INTO transactions(to_user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)",
        (uid, 0, "register", "ایجاد حساب", ts),
    )
    db.commit()

    session.clear()
    session["user_id"] = uid
    return jsonify({"ok": True, "username": username})


@app.post("/api/login")
def api_login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip().lower()
    password = data.get("password") or ""

    db = get_db()
    row = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify({"error": "نام کاربری یا رمز اشتباه است"}), 401

    session.clear()
    session["user_id"] = row["id"]
    return jsonify({"ok": True, "username": row["username"]})


@app.post("/api/logout")
def api_logout():
    session.clear()
    return jsonify({"ok": True})


# =========================================================
# User endpoints
# =========================================================

@app.get("/api/me")
@login_required
def api_me():
    db = get_db()
    user = db.execute(
        "SELECT id, username, balance, created_at FROM users WHERE id=?",
        (session["user_id"],),
    ).fetchone()
    if not user:
        session.clear()
        return jsonify({"error": "کاربر یافت نشد"}), 401

    rows = db.execute("""
        SELECT t.*, fu.username AS from_username, tu.username AS to_username
        FROM transactions t
        LEFT JOIN users fu ON fu.id = t.from_user_id
        LEFT JOIN users tu ON tu.id = t.to_user_id
        WHERE t.from_user_id = ? OR t.to_user_id = ?
        ORDER BY t.id DESC
        LIMIT 100
    """, (user["id"], user["id"])).fetchall()

    return jsonify({
        "id": user["id"],
        "username": user["username"],
        "balance": user["balance"],
        "account_id": f"ACC-{user['id']:08d}",
        "transactions": [serialize_tx(t, user["id"]) for t in rows],
    })


@app.post("/api/transfer")
@login_required
def api_transfer():
    data = request.get_json(silent=True) or {}
    to_username = (data.get("to") or "").strip().lower()
    note = (data.get("note") or "")[:200]
    try:
        amount = int(data.get("amount"))
    except (TypeError, ValueError):
        return jsonify({"error": "مبلغ معتبر نیست"}), 400

    if amount <= 0:
        return jsonify({"error": "مبلغ باید بیشتر از صفر باشد"}), 400

    db = get_db()
    sender = db.execute("SELECT * FROM users WHERE id=?", (session["user_id"],)).fetchone()
    receiver = db.execute("SELECT * FROM users WHERE username=?", (to_username,)).fetchone()

    if not receiver:
        return jsonify({"error": "کاربر گیرنده پیدا نشد"}), 404
    if receiver["id"] == sender["id"]:
        return jsonify({"error": "به خودتان نمی‌توانید انتقال دهید"}), 400
    if sender["balance"] < amount:
        return jsonify({"error": "موجودی کافی نیست"}), 400

    try:
        cur = db.execute(
            "UPDATE users SET balance = balance - ? WHERE id=? AND balance >= ?",
            (amount, sender["id"], amount),
        )
        if cur.rowcount != 1:
            db.rollback()
            return jsonify({"error": "خطا در انتقال"}), 409

        db.execute(
            "UPDATE users SET balance = balance + ? WHERE id=?",
            (amount, receiver["id"]),
        )
        db.execute(
            "INSERT INTO transactions(from_user_id, to_user_id, amount, type, note, created_at) "
            "VALUES (?,?,?,?,?,?)",
            (sender["id"], receiver["id"], amount, "transfer", note, now_iso()),
        )
        db.commit()
    except Exception:
        db.rollback()
        return jsonify({"error": "خطای سرور در انتقال"}), 500

    new_balance = db.execute(
        "SELECT balance FROM users WHERE id=?", (sender["id"],)
    ).fetchone()["balance"]
    return jsonify({"ok": True, "balance": new_balance})


# =========================================================
# Developer
# =========================================================

@app.post("/api/dev/login")
def api_dev_login():
    data = request.get_json(silent=True) or {}
    if (data.get("code") or "").strip() != DEV_CODE:
        return jsonify({"error": "کد اشتباه است"}), 401
    session.clear()
    session["is_dev"] = True
    return jsonify({"ok": True})


@app.get("/api/dev/stats")
@dev_required
def api_dev_stats():
    db = get_db()
    users = db.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
    money = db.execute("SELECT COALESCE(SUM(balance),0) AS s FROM users").fetchone()["s"]
    txs = db.execute("SELECT COUNT(*) AS c FROM transactions").fetchone()["c"]
    return jsonify({"users": users, "money": money, "transactions": txs})


@app.get("/api/dev/users")
@dev_required
def api_dev_users():
    db = get_db()
    rows = db.execute("""
        SELECT u.id, u.username, u.balance, u.created_at,
               (SELECT COUNT(*) FROM transactions
                WHERE from_user_id = u.id OR to_user_id = u.id) AS tx_count
        FROM users u ORDER BY u.id ASC
    """).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/dev/users")
@dev_required
def api_dev_create_user():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip().lower()
    password = data.get("password") or ""
    try:
        balance = max(0, int(data.get("balance") or 0))
    except (TypeError, ValueError):
        return jsonify({"error": "موجودی معتبر نیست"}), 400

    if not valid_username(username):
        return jsonify({"error": "نام کاربری نامعتبر"}), 400
    if len(password) < 4:
        return jsonify({"error": "رمز حداقل ۴ کاراکتر"}), 400

    db = get_db()
    if db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
        return jsonify({"error": "نام کاربری تکراری"}), 409

    ts = now_iso()
    cur = db.execute(
        "INSERT INTO users(username, password_hash, balance, created_at) VALUES (?,?,?,?)",
        (username, generate_password_hash(password), balance, ts),
    )
    uid = cur.lastrowid
    db.execute(
        "INSERT INTO transactions(to_user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)",
        (uid, 0, "register", "ایجاد توسط Developer", ts),
    )
    if balance > 0:
        db.execute(
            "INSERT INTO transactions(to_user_id, amount, type, note, created_at) VALUES (?,?,?,?,?)",
            (uid, balance, "credit", "موجودی اولیه", ts),
        )
    db.commit()
    return jsonify({"ok": True, "id": uid})


@app.delete("/api/dev/users/<int:uid>")
@dev_required
def api_dev_delete_user(uid):
    db = get_db()
    db.execute("DELETE FROM transactions WHERE from_user_id=? OR to_user_id=?", (uid, uid))
    db.execute("DELETE FROM users WHERE id=?", (uid,))
    db.commit()
    return jsonify({"ok": True})


@app.post("/api/dev/adjust")
@dev_required
def api_dev_adjust():
    data = request.get_json(silent=True) or {}
    try:
        uid = int(data.get("user_id"))
        amount = int(data.get("amount"))
    except (TypeError, ValueError):
        return jsonify({"error": "داده نامعتبر"}), 400
    if amount == 0:
        return jsonify({"error": "مبلغ صفر مجاز نیست"}), 400

    note = (data.get("note") or "")[:200]
    db = get_db()
    user = db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not user:
        return jsonify({"error": "کاربر یافت نشد"}), 404

    new_balance = max(0, user["balance"] + amount)
    db.execute("UPDATE users SET balance=? WHERE id=?", (new_balance, uid))

    is_credit = amount > 0
    db.execute(
        "INSERT INTO transactions(from_user_id, to_user_id, amount, type, note, created_at) "
        "VALUES (?,?,?,?,?,?)",
        (
            None if is_credit else uid,
            uid if is_credit else None,
            abs(amount),
            "credit" if is_credit else "debit",
            note or ("واریز توسط مدیر" if is_credit else "برداشت توسط مدیر"),
            now_iso(),
        ),
    )
    db.commit()
    return jsonify({"ok": True, "balance": new_balance})


@app.get("/api/dev/users/<int:uid>/history")
@dev_required
def api_dev_history(uid):
    db = get_db()
    user = db.execute(
        "SELECT id, username, balance FROM users WHERE id=?", (uid,)
    ).fetchone()
    if not user:
        return jsonify({"error": "کاربر یافت نشد"}), 404

    rows = db.execute("""
        SELECT t.*, fu.username AS from_username, tu.username AS to_username
        FROM transactions t
        LEFT JOIN users fu ON fu.id = t.from_user_id
        LEFT JOIN users tu ON tu.id = t.to_user_id
        WHERE t.from_user_id = ? OR t.to_user_id = ?
        ORDER BY t.id DESC
    """, (uid, uid)).fetchall()

    return jsonify({
        "username": user["username"],
        "balance": user["balance"],
        "transactions": [serialize_tx(t, uid) for t in rows],
    })


# =========================================================
# Boot
# =========================================================

init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)