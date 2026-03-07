/**
 * WHOOP MCP Server for Claude iOS
 * Real-time fitness data integration with automatic OAuth and caching
 * Deploy on Railway or similar platform for iOS access
 */

import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import fetch from "node-fetch";
import dotenv from "dotenv";
import sqlite3 from "sqlite3";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const __filename = fileURLToPath(import.meta.url);

const client = new Anthropic();
const app = express();
const PORT = process.env.PORT || 3000;

// Database setup
const db = new sqlite3.Database(path.join(__dirname, "whoop.db"));

const dbRun = (sql, params = []) =>
  new Promise((res, rej) =>
    db.run(sql, params, function (err) {
      if (err) rej(err);
      else res(this);
    })
  );

const dbGet = (sql, params = []) =>
  new Promise((res, rej) =>
    db.get(sql, params, (err, row) => {
      if (err) rej(err);
      else res(row);
    })
  );

// Initialize database
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS tokens (
      id INTEGER PRIMARY KEY,
      access_token TEXT UNIQUE,
      refresh_token TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME
    )
  `);
});

// Middleware
app.use(express.json());

// ============================================
// WHOOP DATA FETCHING FUNCTIONS
// ============================================

async function getWhoopAccessToken() {
  try {
    const token = await dbGet(
      "SELECT access_token FROM tokens WHERE expires_at > datetime('now') LIMIT 1"
    );
    if (token) return token.access_token;

    // If no valid token, we need to authenticate first
    throw new Error(
      "No valid token. Please authenticate via /auth-url first."
    );
  } catch (error) {
    console.error("Error getting access token:", error);
    throw error;
  }
}

async function fetchWhoopData(endpoint) {
  try {
    const accessToken = await getWhoopAccessToken();
    const response = await fetch(`https://api.prod.whoop.com/developer/v1${endpoint}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      throw new Error(`WHOOP API error: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    console.error(`Error fetching ${endpoint}:`, error);
    throw error;
  }
}

// ============================================
// TOOL IMPLEMENTATIONS
// ============================================

async function get_whoop_overview() {
  try {
    const cycles = await fetchWhoopData(
      "/cycles?limit=1&sort=created_at:desc"
    );
    if (!cycles.records || cycles.records.length === 0) {
      return { error: "No recent cycle data" };
    }

    const cycle = cycles.records[0];
    return {
      date: cycle.created_at?.split("T")[0],
      recovery_score: cycle.recovery?.score || null,
      sleep_score: cycle.sleep?.score || null,
      strain_score: cycle.strain?.score || null,
      summary: `Today: Recovery ${cycle.recovery?.score || "N/A"}%, Sleep ${cycle.sleep?.score || "N/A"}%, Strain ${cycle.strain?.score || "N/A"}`,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function get_recovery_trends() {
  try {
    const cycles = await fetchWhoopData("/cycles?limit=30");
    const trends = cycles.records?.map((c) => ({
      date: c.created_at?.split("T")[0],
      recovery: c.recovery?.score,
      rhr: c.recovery?.resting_heart_rate,
      hrv: c.recovery?.heart_rate_variability,
    })) || [];

    return {
      period: "30 days",
      data: trends,
      summary: `30-day recovery and HR trends retrieved`,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function get_sleep_analysis() {
  try {
    const cycles = await fetchWhoopData("/cycles?limit=7");
    const sleepData = cycles.records
      ?.filter((c) => c.sleep)
      .map((c) => ({
        date: c.created_at?.split("T")[0],
        duration_minutes: c.sleep?.score,
        efficiency: c.sleep?.need_breakdown?.baseline_milli_hours,
      })) || [];

    return {
      period: "7 days",
      data: sleepData,
      summary: `Sleep analysis for last 7 days retrieved`,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function get_workout_history() {
  try {
    const workouts = await fetchWhoopData("/workouts?limit=10");
    const history = workouts.records
      ?.map((w) => ({
        date: w.created_at?.split("T")[0],
        sport: w.sport?.name,
        duration_minutes: Math.round(
          (w.end?.timestamp - w.start?.timestamp) / 60000
        ),
        strain: w.score?.strain,
        hr_zone: "Zone " + (w.score?.zone || "unknown"),
      })) || [];

    return {
      period: "Recent",
      data: history,
      summary: `Last 10 workouts retrieved`,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function get_strain_trends() {
  try {
    const cycles = await fetchWhoopData("/cycles?limit=30");
    const trends = cycles.records
      ?.map((c) => ({
        date: c.created_at?.split("T")[0],
        strain: c.strain?.score,
      }))
      .sort((a, b) => b.strain - a.strain)
      .slice(0, 5) || [];

    return {
      period: "30 days",
      top_workouts: trends,
      summary: `Top 5 strain days identified`,
    };
  } catch (error) {
    return { error: error.message };
  }
}

// ============================================
// TOOL PROCESSING
// ============================================

const tools = {
  get_whoop_overview,
  get_recovery_trends,
  get_sleep_analysis,
  get_workout_history,
  get_strain_trends,
};

async function processToolCall(toolName, toolInput) {
  if (!tools[toolName]) {
    throw new Error(`Unknown tool: ${toolName}`);
  }
  return await tools[toolName](toolInput);
}

// ============================================
// API ENDPOINTS
// ============================================

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// Get WHOOP auth URL
app.get("/auth-url", (req, res) => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: process.env.WHOOP_CLIENT_ID,
    client_secret: "84878c8044d2e560f8e741f044ea33f2cdc29b1cb383598f7bf51ab63583027c",
    redirect_uri: process.env.WHOOP_REDIRECT_URI,
    scope: "read:recovery read:cycles read:sleep read:workout read:profile",
  });

  const authUrl = `https://api.prod.whoop.com/oauth/oauth2/authorize?${params}`;
  res.json({ auth_url: authUrl });
});

// OAuth callback
app.get("/oauth/callback", async (req, res) => {
  const { code } = req.query;

  //if (!code) {
  //  return res.status(400).json({ error: "Missing authorization code" });
  //}

  try {
    const tokenResponse = await fetch(
      "https://api.prod.whoop.com/oauth/oauth2/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          client_id: process.env.WHOOP_CLIENT_ID,
          client_secret: process.env.WHOOP_CLIENT_SECRET,
          redirect_uri: process.env.WHOOP_REDIRECT_URI,
        }),
      }
    );

    if (!tokenResponse.ok) {
      throw new Error(`WHOOP token error: ${tokenResponse.status}`);
    }

    const data = await tokenResponse.json();

    const expiresAt = new Date(
      Date.now() + data.expires_in * 1000
    ).toISOString();

    await dbRun(
      "INSERT OR REPLACE INTO tokens (access_token, refresh_token, expires_at) VALUES (?, ?, ?)",
      [data.access_token, data.refresh_token, expiresAt]
    );

    res.json({
      success: true,
      message: "WHOOP account authorized! You can now use Claude WHOOP integration.",
    });
  } catch (error) {
    console.error("OAuth error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Exchange auth code for token
app.post("/exchange-token", async (req, res) => {
  const { code } = req.body;

  if (!code) {
    return res.status(400).json({ error: "Missing authorization code" });
  }

  try {
    const tokenResponse = await fetch(
      "https://api.prod.whoop.com/oauth/oauth2/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          client_id: process.env.WHOOP_CLIENT_ID,
          client_secret: process.env.WHOOP_CLIENT_SECRET,
          redirect_uri: process.env.WHOOP_REDIRECT_URI,
        }),
      }
    );

    if (!tokenResponse.ok) {
      throw new Error(`WHOOP token error: ${tokenResponse.status}`);
    }

    const data = await tokenResponse.json();
    const expiresAt = new Date(
      Date.now() + data.expires_in * 1000
    ).toISOString();

    await dbRun(
      "INSERT OR REPLACE INTO tokens (access_token, refresh_token, expires_at) VALUES (?, ?, ?)",
      [data.access_token, data.refresh_token, expiresAt]
    );

    res.json({ success: true, access_token: data.access_token });
  } catch (error) {
    console.error("Token error:", error);
    res.status(500).json({ error: error.message });
  }
});

// MCP Tools endpoint - PROPERLY FORMATTED FOR CLAUDE
app.post("/mcp/tools", express.json(), (req, res) => {
  res.json({
    tools: [
      {
        name: "get_whoop_overview",
        description: "Get today's recovery, sleep, and strain scores from WHOOP",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_recovery_trends",
        description: "Get 30-day recovery and heart rate trends",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_sleep_analysis",
        description: "Get sleep duration, stages, and efficiency metrics",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_workout_history",
        description: "Get recent workouts with strain and heart rate zone data",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "get_strain_trends",
        description: "Get daily strain trends and identify top workouts",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
    ],
  });
});

// ============================================
// START SERVER
// ============================================

app.listen(PORT, () => {
  console.log(`🚀 WHOOP MCP Server running on port ${PORT}`);
  console.log(`📱 Ready for Claude iOS integration`);
  console.log(`🏥 Health check: GET /health`);
  console.log(`🔧 MCP Tools: POST /mcp/tools`);
});

export { tools, processToolCall };
