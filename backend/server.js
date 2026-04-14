import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import "dotenv/config";

const PORT = process.env.PORT || 4000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/realtime-api";

mongoose.connect(MONGO_URI)
  .then(() => console.log("Connected to MongoDB successfully!"))
  .catch((err) => console.error("MongoDB connection error:", err));

const itemSchema = new mongoose.Schema({
  name: { type: String, required: true },
  description: { type: String, default: "" },
  status: { type: String, required: true }
}, { timestamps: true });

itemSchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    if (ret._id) {
      ret.id = ret._id.toString();
      delete ret._id;
    }
  }
});

const Item = mongoose.model("Item", itemSchema);

const clients = new Set();

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(payload));
}

function broadcast(event) {
  const message = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of clients) {
    client.write(message);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      if (!data) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function notFound(res) {
  sendJson(res, 404, { message: "Resource not found" });
}

function validateItem(payload) {
  if (!payload.name || typeof payload.name !== "string") {
    return "Name is required";
  }

  if (!payload.status || typeof payload.status !== "string") {
    return "Status is required";
  }

  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const { pathname } = url;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    res.end();
    return;
  }

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*"
    });
    Item.find().then(dbItems => {
      res.write(`data: ${JSON.stringify({ type: "snapshot", payload: dbItems })}\n\n`);
    });

    clients.add(res);
    req.on("close", () => {
      clients.delete(res);
    });
    return;
  }

  if (req.method === "GET" && pathname === "/items") {
    try {
      const allItems = await Item.find().sort({ createdAt: -1 });
      sendJson(res, 200, allItems);
    } catch (err) {
      sendJson(res, 500, { message: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/items") {
    try {
      const payload = await readBody(req);
      const error = validateItem(payload);

      if (error) {
        sendJson(res, 400, { message: error });
        return;
      }

      const newItem = await Item.create({
        name: payload.name.trim(),
        description: (payload.description || "").trim(),
        status: payload.status.trim()
      });

      broadcast({ type: "created", payload: newItem });
      sendJson(res, 201, newItem);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
    }
    return;
  }

  if (pathname.startsWith("/items/")) {
    const id = pathname.split("/")[2];
    
    let existingItem;
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        notFound(res);
        return;
      }
      existingItem = await Item.findById(id);
      if (!existingItem) {
        notFound(res);
        return;
      }
    } catch (err) {
      sendJson(res, 500, { message: err.message });
      return;
    }

    if (req.method === "PUT") {
      try {
        const payload = await readBody(req);
        const error = validateItem(payload);

        if (error) {
          sendJson(res, 400, { message: error });
          return;
        }

        const updatedItem = await Item.findByIdAndUpdate(id, {
          name: payload.name.trim(),
          description: (payload.description || "").trim(),
          status: payload.status.trim()
        }, { new: true });

        broadcast({ type: "updated", payload: updatedItem });
        sendJson(res, 200, updatedItem);
      } catch (error) {
        sendJson(res, 400, { message: error.message });
      }
      return;
    }

    if (req.method === "DELETE") {
      try {
        const removedItem = await Item.findByIdAndDelete(id);
        broadcast({ type: "deleted", payload: removedItem });
        sendJson(res, 200, removedItem);
      } catch (error) {
        sendJson(res, 400, { message: error.message });
      }
      return;
    }
  }

  notFound(res);
});

server.listen(PORT, () => {
  console.log(`API server listening on http://localhost:${PORT}`);
});
