console.log("SERVER.JS 已經開始執行！");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

// 產生 6 碼房間代碼
function createRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;

  do {
    code = Array.from(
      { length: 6 },
      () => chars[Math.floor(Math.random() * chars.length)]
    ).join("");
  } while (rooms.has(code));

  return code;
}

// 取得房間公開資訊

function generateAnswer() {
  const digits = "0123456789".split("");

  for (let i = digits.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }

  return digits.slice(0, 4).join("");
}

function calculateAB(answer, guess) {
  let A = 0;
  let B = 0;

  for (let i = 0; i < 4; i++) {
    if (guess[i] === answer[i]) {
      A++;
    } else if (answer.includes(guess[i])) {
      B++;
    }
  }

  return { A, B };
}

function getRoomInfo(room) {
  return {
    code: room.code,
    type: room.type,
    hostId: room.hostId,
    maxPlayers: room.maxPlayers,
    players: room.players.map(player => ({
      id: player.id,
      name: player.name
    })),
    playerCount: room.players.length,

    // 公開的遊戲狀態，不包含秘密答案
    game: {
      started: room.game.started,
      currentTurnIndex: room.game.currentTurnIndex,
      currentTurnPlayerId:
        room.players[room.game.currentTurnIndex]?.id || null,
      history: room.game.history,
      winnerId: room.game.winnerId
    }
  };
}


// 更新公開房間列表
function broadcastPublicRooms() {
  const publicRooms = [];

  for (const room of rooms.values()) {
    if (room.type === "public") {
      publicRooms.push(getRoomInfo(room));
    }
  }

  io.emit("public-rooms-updated", publicRooms);
}

// 通知房間內所有玩家
function updateRoom(room) {
  io.to(room.code).emit("room-updated", getRoomInfo(room));
  broadcastPublicRooms();
}


// 玩家離開房間
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;

  const room = rooms.get(code);
  socket.data.roomCode = null;

  if (!room) return;

  // 記錄離開玩家原本的位置
  const leavingIndex = room.players.findIndex(
    player => player.id === socket.id
  );

  const wasHost = room.hostId === socket.id;
  const wasCurrentTurn =
    room.players[room.game.currentTurnIndex]?.id === socket.id;

  // 移除玩家
  room.players = room.players.filter(
    player => player.id !== socket.id
  );

  socket.leave(code);

  // 房間沒有人，刪除房間
  if (room.players.length === 0) {
    rooms.delete(code);
    broadcastPublicRooms();
    return;
  }

  // 房主離開，由第一位剩餘玩家接任
  if (wasHost) {
    room.hostId = room.players[0].id;
  }

  // 遊戲進行中，調整回合
  if (room.game.started) {
    if (room.players.length < 2) {
      room.game.started = false;
      room.game.answer = null;
      room.game.winnerId = null;
      room.game.currentTurnIndex = 0;
    } else {
      if (wasCurrentTurn) {
        room.game.currentTurnIndex =
          leavingIndex % room.players.length;
      } else if (leavingIndex < room.game.currentTurnIndex) {
        room.game.currentTurnIndex--;
      }

      room.game.currentTurnIndex =
        room.game.currentTurnIndex % room.players.length;
    }
  } else {
    room.game.currentTurnIndex = 0;
  }

  updateRoom(room);
  broadcastPublicRooms();
}


io.on("connection", socket => {
  console.log("玩家連線：", socket.id);

  // 開始 1A2B 遊戲
  socket.on("start-game", () => {
    const code = socket.data.roomCode;

    if (!code) {
      return socket.emit("room-error", "請先加入房間！");
    }

    const room = rooms.get(code);

    if (!room) {
      return socket.emit("room-error", "找不到房間！");
    }

    if (room.hostId !== socket.id) {
      return socket.emit("room-error", "只有房主可以開始遊戲！");
    }

    if (room.players.length < 2) {
      return socket.emit("room-error", "至少需要 2 位玩家才能開始！");
    }

    if (room.game.started) {
      return socket.emit("room-error", "遊戲已經開始！");
    }

    // 產生秘密答案
    room.game.started = true;
    room.game.answer = generateAnswer();
    room.game.currentTurnIndex = 0;
    room.game.history = [];
    room.game.winnerId = null;

    // 通知所有玩家
    updateRoom(room);

    console.log("遊戲開始，房間：", code);
  });

  // 玩家提交猜測
  socket.on("make-guess", (data = {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);

    if (!room) {
      return socket.emit("room-error", "找不到房間！");
    }

    if (!room.game.started) {
      return socket.emit("room-error", "遊戲尚未開始！");
    }

    if (room.game.winnerId) {
      return socket.emit("room-error", "遊戲已經結束！");
    }

    const currentPlayer =
      room.players[room.game.currentTurnIndex];

    if (!currentPlayer || currentPlayer.id !== socket.id) {
      return socket.emit("room-error", "還沒輪到你！");
    }

    const guess = String(data.guess || "").trim();

    if (!/^\d{4}$/.test(guess) ||
        new Set(guess).size !== 4) {
      return socket.emit(
        "room-error",
        "請輸入四位不重複的數字！"
      );
    }

    const result = calculateAB(room.game.answer, guess);

    room.game.history.push({
      playerId: socket.id,
      playerName: currentPlayer.name,
      guess,
      A: result.A,
      B: result.B
    });

    if (result.A === 4) {
      room.game.winnerId = socket.id;
      room.game.started = false;
    } else {
      room.game.currentTurnIndex =
        (room.game.currentTurnIndex + 1) % room.players.length;
    }

    updateRoom(room);

    console.log(
      "玩家猜測：",
      currentPlayer.name,
      guess,
      result.A + "A" + result.B + "B"
    );
  });

  // 建立房間
  socket.on("create-room", (data = {}) => {
    console.log("收到建立房間請求！", data);

    if (socket.data.roomCode) {
      leaveRoom(socket);
    }

    const name = String(data.name || "").trim().slice(0, 12);
    const type = data.type === "private" ? "private" : "public";
    const maxPlayers = Number(data.maxPlayers);

    if (!name) {
      return socket.emit("room-error", "請先輸入玩家名稱！");
    }

    if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 8) {
      return socket.emit("room-error", "房間人數必須為 2～8 人！");
    }

    const code = createRoomCode();

    
const room = {
  code,
  type,
  hostId: socket.id,
  maxPlayers,
  players: [{
    id: socket.id,
    name
  }],

  // 1A2B 遊戲資料
  game: {
    started: false,
    answer: null,
    currentTurnIndex: 0,
    history: [],
    winnerId: null
  }
};


    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);

    socket.emit("room-joined", getRoomInfo(room));
    updateRoom(room);

    console.log("建立房間：", code);
  });

  // 加入房間
  socket.on("join-room", (data = {}) => {
    const name = String(data.name || "").trim().slice(0, 12);
    const code = String(data.code || "").trim().toUpperCase();

    if (!name) {
      return socket.emit("room-error", "請先輸入玩家名稱！");
    }

    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      return socket.emit("room-error", "房間代碼格式不正確！");
    }

    const room = rooms.get(code);

    if (!room) {
      return socket.emit("room-error", "找不到這個房間！");
    }

    if (room.players.length >= room.maxPlayers) {
      return socket.emit("room-error", "房間人數已滿！");
    }

    if (room.players.some(player => player.id === socket.id)) {
      return socket.emit("room-error", "你已經在這個房間！");
    }

    if (socket.data.roomCode) {
      leaveRoom(socket);
    }

    room.players.push({
      id: socket.id,
      name
    });

    socket.data.roomCode = code;
    socket.join(code);

    socket.emit("room-joined", getRoomInfo(room));
    updateRoom(room);

    console.log(name + " 加入房間：" + code);
  });

  // 取得公開房間列表
  socket.on("get-public-rooms", () => {
    const publicRooms = [];

    for (const room of rooms.values()) {
      if (room.type === "public") {
        publicRooms.push(getRoomInfo(room));
      }
    }

    socket.emit("public-rooms-updated", publicRooms);
  });

  // 離開房間
  socket.on("leave-room", () => {
    leaveRoom(socket);
  });

  // 玩家斷線
  socket.on("disconnect", () => {
    console.log("玩家離線：", socket.id);
    leaveRoom(socket);
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "online" });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log("================================");
  console.log("  1A2B NEON ARENA SERVER ONLINE");
  console.log("  http://localhost:" + PORT);
  console.log("================================");
});
