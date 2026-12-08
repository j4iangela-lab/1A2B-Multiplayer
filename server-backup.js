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
    playerCount: room.players.length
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

  room.players = room.players.filter(
    player => player.id !== socket.id
  );

  socket.leave(code);

  if (room.players.length === 0) {
    rooms.delete(code);
  } else {
    if (room.hostId === socket.id) {
      room.hostId = room.players[0].id;
    }

    updateRoom(room);
  }

  broadcastPublicRooms();
}

io.on("connection", socket => {
  console.log("玩家連線：", socket.id);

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
      }]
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
