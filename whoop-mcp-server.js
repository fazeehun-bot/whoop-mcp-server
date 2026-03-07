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
const app = express();
const PORT = process.env.PORT || 3000;

// Database setup
const db = new sqlite3.Database(path.join(__dirname, "whoop.db"));

// Initialize database tables
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS tokens (
      id INTEGER PRIMARY KEY,
      access_token TEXT,
      refresh_token TEXT,
      expires_at INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS cache (
      id INTEGER PRIMARY KEY,
      data_type TEXT,
      data JSON,
      expires_at INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
});

// ============ WHOOP API Client ============

class WhoopClient {
  constructor() {
    this.clientId = process.env.WHOOP_CLIENT_ID;
    this.clientSecret = process.env.WHOOP_CLIENT_SECRET;
    this.redirectUri = process.env.WHOOP_REDIRECT_URI;
    this.baseUrl = "https://api.whoop.com/api/v2";
  }

  async getAccessToken() {
    return new Promise((resolve, reject) => {
      db.get(
        `SELECT access_token, refresh_token, expires_at FROM tokens ORDER BY created_at DESC LIMIT 1`,
        async (err, row) => {
          if (err) reject(err);

          if (!row) {
            reject(new Error("No tokens found. Please authorize first."));
            return;
          }

          // Check if token is expired
          if (row.expires_at < Date.now()) {
            try {
              const newToken = await this.refreshAccessToken(row.refresh_token);
              resolve(newToken);
            } catch (error) {
              reject(error);
            }
          } else {
            resolve(row.access_token);
          }
        }
      );
    });
  }

  async refreshAccessToken(refreshToken) {
    const response = await fetch("https://api.whoop.com/oauth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });

    if (!response.ok) {
      throw new Error("Failed to refresh token");
    }

    const data = await response.json();
    const expiresAt = Date.now() + data.expires_in * 1000;

    // Store new token
    return new Promise((resolve, reject) => {
      db.run(
        `INSERT INTO tokens (access_token, refresh_token, expires_at) VALUES (?, ?, ?)`,
        [data.access_token, data.refresh_token, expiresAt],
        (err) => {
          if (err) reject(err);
          else resolve(data.access_token);
        }
      );
    });
  }

  async request(endpoint, options = {}) {
    const token = await this.getAccessToken();
    const url = `${this.baseUrl}${endpoint}`;

    const response = await fetch(url, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`WHOOP API error: ${response.status}`);
    }

    return response.json();
  }

  async getUserProfile() {
    return this.request("/user/profile/user");
  }

  async getRecovery(startDate, endDate) {
    const params = new URLSearchParams({
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      limit: 100,
    });
    return this.request(`/recovery?${params}`);
  }

  async getSleep(startDate, endDate) {
    const params = new URLSearchParams({
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      limit: 100,
    });
    return this.request(`/sleep?${params}`);
  }

  async getWorkouts(startDate, endDate) {
    const params = new URLSearchParams({
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      limit: 100,
    });
    return this.request(`/workout?${params}`);
  }

  async getCycles(startDate, endDate) {
    const params = new URLSearchParams({
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      limit: 100,
    });
    return this.request(`/cycle?${params}`);
  }
}

const whoopClient = new WhoopClient();

// ============ MCP Tools ============

const tools = [
  {
    name: "get_whoop_overview",
    description: "Get today's WHOOP metrics (recovery, strain, sleep scores)",
    input_schema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Date in YYYY-MM-DD format (defaults to today)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_recovery_trends",
    description: "Get 30-day recovery trends including HRV and RHR",
    input_schema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Number of days to look back (default: 30)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_sleep_analysis",
    description: "Get sleep data with duration, stages, and quality metrics",
    input_schema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Number of days to analyze (default: 14)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_workout_history",
    description: "Get recent workout data with strain and heart rate zones",
    input_schema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Number of days to look back (default: 30)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_strain_trends",
    description: "Get strain trends and activity analysis",
    input_schema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Number of days to analyze (default: 30)",
        },
      },
      required: [],
    },
  },
];

// ============ Tool Implementations ============

async function handleGetWhoopOverview(input) {
  const date = input.date
    ? new Date(input.date)
    : new Date(new Date().toISOString().split("T")[0]);
  const nextDay = new Date(date);
  nextDay.setDate(nextDay.getDate() + 1);

  try {
    const [recovery, sleep, cycles] = await Promise.all([
      whoopClient.getRecovery(date, nextDay),
      whoopClient.getSleep(date, nextDay),
      whoopClient.getCycles(date, nextDay),
    ]);

    return {
      date: date.toISOString().split("T")[0],
      recovery: recovery.records?.[0] || null,
      sleep: sleep.records?.[0] || null,
      cycles: cycles.records?.[0] || null,
      summary: {
        recoveryScore: recovery.records?.[0]?.score || "N/A",
        sleepDuration: sleep.records?.[0]?.duration_ms
          ? (sleep.records[0].duration_ms / 3600000).toFixed(1) + " hours"
          : "N/A",
        cycleStrain: cycles.records?.[0]?.strain || "N/A",
      },
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function handleGetRecoveryTrends(input) {
  const days = input.days || 30;
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  try {
    const data = await whoopClient.getRecovery(startDate, endDate);

    const trends = {
      period: `Last ${days} days`,
      recovery_scores: data.records?.map((r) => ({
        date: r.created_at?.split("T")[0],
        score: r.score,
        hrv: r.heart_rate_variability_rmssd,
        rhr: r.resting_heart_rate,
      })) || [],
      averages: {
        avg_recovery: (
          data.records?.reduce((sum, r) => sum + (r.score || 0), 0) /
          (data.records?.length || 1)
        ).toFixed(1),
        avg_hrv: (
          data.records?.reduce(
            (sum, r) => sum + (r.heart_rate_variability_rmssd || 0),
            0
          ) / (data.records?.length || 1)
        ).toFixed(1),
        avg_rhr: (
          data.records?.reduce((sum, r) => sum + (r.resting_heart_rate || 0), 0) /
          (data.records?.length || 1)
        ).toFixed(1),
      },
    };

    return trends;
  } catch (error) {
    return { error: error.message };
  }
}

async function handleGetSleepAnalysis(input) {
  const days = input.days || 14;
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  try {
    const data = await whoopClient.getSleep(startDate, endDate);

    const analysis = {
      period: `Last ${days} days`,
      sleep_records: data.records?.map((s) => ({
        date: s.created_at?.split("T")[0],
        duration_hours: (s.duration_ms / 3600000).toFixed(1),
        sleep_efficiency: s.sleep_efficiency_percentage,
        rem_sleep: s.rem_sleep_duration_ms
          ? (s.rem_sleep_duration_ms / 3600000).toFixed(1) + " hours"
          : "N/A",
        deep_sleep: s.deep_sleep_duration_ms
          ? (s.deep_sleep_duration_ms / 3600000).toFixed(1) + " hours"
          : "N/A",
        light_sleep: s.light_sleep_duration_ms
          ? (s.light_sleep_duration_ms / 3600000).toFixed(1) + " hours"
          : "N/A",
      })) || [],
      averages: {
        avg_duration_hours: (
          data.records?.reduce((sum, s) => sum + (s.duration_ms || 0), 0) /
          (data.records?.length || 1) /
          3600000
        ).toFixed(1),
        avg_efficiency: (
          data.records?.reduce(
            (sum, s) => sum + (s.sleep_efficiency_percentage || 0),
            0
          ) / (data.records?.length || 1)
        ).toFixed(1),
      },
    };

    return analysis;
  } catch (error) {
    return { error: error.message };
  }
}

async function handleGetWorkoutHistory(input) {
  const days = input.days || 30;
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  try {
    const data = await whoopClient.getWorkouts(startDate, endDate);

    const history = {
      period: `Last ${days} days`,
      total_workouts: data.records?.length || 0,
      workouts: data.records?.map((w) => ({
        date: w.created_at?.split("T")[0],
        sport: w.sport?.name || "Unknown",
        duration_minutes: (w.duration_ms / 60000).toFixed(0),
        strain: w.strain,
        calories: w.kilojoules ? (w.kilojoules * 0.239).toFixed(0) : "N/A",
        avg_heart_rate: w.average_heart_rate,
        max_heart_rate: w.max_heart_rate,
      })) || [],
      summary: {
        total_strain: data.records
          ?.reduce((sum, w) => sum + (w.strain || 0), 0)
          .toFixed(1),
        avg_strain: (
          data.records?.reduce((sum, w) => sum + (w.strain || 0), 0) /
          (data.records?.length || 1)
        ).toFixed(2),
      },
    };

    return history;
  } catch (error) {
    return { error: error.message };
  }
}

async function handleGetStrainTrends(input) {
  const days = input.days || 30;
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  try {
    const [cycles, workouts] = await Promise.all([
      whoopClient.getCycles(startDate, endDate),
      whoopClient.getWorkouts(startDate, endDate),
    ]);

    const trends = {
      period: `Last ${days} days`,
      daily_strain: cycles.records?.map((c) => ({
        date: c.created_at?.split("T")[0],
        strain: c.strain,
        recovery: c.score,
      })) || [],
      top_workouts: workouts.records
        ?.sort((a, b) => (b.strain || 0) - (a.strain || 0))
        .slice(0, 5)
        .map((w) => ({
          date: w.created_at?.split("T")[0],
          sport: w.sport?.name,
          strain: w.strain,
        })) || [],
      analysis: {
        total_cycles: cycles.records?.length || 0,
        total_workouts: workouts.records?.length || 0,
        avg_daily_strain: (
          cycles.records?.reduce((sum, c) => sum + (c.strain || 0), 0) /
          (cycles.records?.length || 1)
        ).toFixed(2),
      },
    };

    return trends;
  } catch (error) {
    return { error: error.message };
  }
}

// ============ Tool Router ============

async function processToolCall(toolName, toolInput) {
  switch (toolName) {
    case "get_whoop_overview":
      return await handleGetWhoopOverview(toolInput);
    case "get_recovery_trends":
      return await handleGetRecoveryTrends(toolInput);
    case "get_sleep_analysis":
      return await handleGetSleepAnalysis(toolInput);
    case "get_workout_history":
      return await handleGetWorkoutHistory(toolInput);
    case "get_strain_trends":
      return await handleGetStrainTrends(toolInput);
    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}

// ============ Express Routes ============

// OAuth callback handler
app.get("/oauth/callback", (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.status(400).send("Missing authorization code");
  }

  // Store the code for the user to use
  res.send(`
    <html>
      <body style="font-family: Arial; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0;">
        <div style="text-align: center; background: #f5f5f5; padding: 40px; border-radius: 10px; max-width: 500px;">
          <h1>✅ Authorization Successful!</h1>
          <p style="font-size: 16px; color: #666;">Your WHOOP account has been authorized.</p>
          <div style="background: white; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: left;">
            <p><strong>Authorization Code:</strong></p>
            <code style="background: #f0f0f0; padding: 10px; display: block; border-radius: 5px; word-break: break-all;">${code}</code>
          </div>
          <p style="color: #666; font-size: 14px;">
            Copy this code and paste it in your Claude chat to complete the setup.
          </p>
        </div>
      </body>
    </html>
  `);
});

// Exchange authorization code for token
app.post("/exchange-token", express.json(), async (req, res) => {
  const { code } = req.body;

  if (!code) {
    return res.status(400).json({ error: "Missing authorization code" });
  }

  try {
    const response = await fetch("https://api.whoop.com/oauth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        client_id: process.env.WHOOP_CLIENT_ID,
        client_secret: process.env.WHOOP_CLIENT_SECRET,
        redirect_uri: process.env.WHOOP_REDIRECT_URI,
      }),
    });

    if (!response.ok) {
      throw new Error("Failed to exchange token");
    }

    const data = await response.json();
    const expiresAt = Date.now() + data.expires_in * 1000;

    // Store token in database
    return new Promise((resolve, reject) => {
      db.run(
        `INSERT INTO tokens (access_token, refresh_token, expires_at) VALUES (?, ?, ?)`,
        [data.access_token, data.refresh_token, expiresAt],
        (err) => {
          if (err) {
            reject(err);
            res.status(500).json({ error: "Failed to store token" });
          } else {
            res.json({ success: true, message: "Token stored successfully" });
          }
        }
      );
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// MCP Tool endpoint
app.post("/mcp/tools", express.json(), async (req, res) => {
  res.json({
    tools: [
      {
        name: "get_whoop_overview",
        description: "Get today's recovery, sleep, and strain scores",
        inputSchema: {
          type: "object",
          properties: {}
        }
      },
      {
        name: "get_recovery_trends",
        description: "Get 30-day recovery and HR trends",
        inputSchema: {
          type: "object",
          properties: {}
        }
      },
      {
        name: "get_sleep_analysis",
        description: "Get sleep duration, stages, and efficiency",
        inputSchema: {
          type: "object",
          properties: {}
        }
      },
      {
        name: "get_workout_history",
        description: "Get recent workouts with strain and HR data",
        inputSchema: {
          type: "object",
          properties: {}
        }
      },
      {
        name: "get_strain_trends",
        description: "Get daily strain trends and top workouts",
        inputSchema: {
          type: "object",
          properties: {}
        }
      }
    ]
  });
});

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// OAuth authorization URL
app.get("/auth-url", (req, res) => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: process.env.WHOOP_CLIENT_ID,
    redirect_uri: process.env.WHOOP_REDIRECT_URI,
    scope: "read:recovery read:cycles read:sleep read:workout read:profile",
  });

  const authUrl = `https://api.whoop.com/oauth/oauth2/authorize?${params}`;
  res.json({ auth_url: authUrl });
});

// Start server
// Health check endpoint app.get("/health", (req, res) => { res.json({ status: "ok" }); });
app.listen(PORT, () => {
  console.log(`🚀 WHOOP MCP Server running on port ${PORT}`);
  console.log(`📱 Ready for Claude iOS integration`);
});

export { tools, processToolCall };
