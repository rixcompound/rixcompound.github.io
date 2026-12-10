import "dotenv/config";
import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import nodemailer from "nodemailer";
import { 
  getAvailabilityDirect, 
  createBookingDirect, 
  getBookingDirect, 
  getAllBookingsDirect,
  getClosedDatesDirect,
  addClosedDateDirect,
  removeClosedDateDirect,
  getNoticeDirect,
  saveNoticeDirect,
  deleteNoticeDirect,
  parseSafeTime,
  SiteNotice
} from "./src/lib/firebase";

interface Booking {
  id: string;
  name: string;
  email: string;
  phone: string;
  idNumber?: string;
  date: string;
  slot: string;
  slots?: string[];
  bikeType: "PitBike" | "QuadBike" | "GroupPackage" | "Mixed";
  packageName?: string;
  quantity: number;
  pitBikeQty?: number;
  quadBikeQty?: number;
  goKartQty?: number;
  miniBikeQty?: number;
  amount: number;
  paid: boolean;
  paymentStatus?: string;
  confirmedAt?: string;
  createdAt: string;
  calendarEventId?: string;
  syncedToCalendar?: boolean;
}

const PORT = Number(process.env.PORT) || 3000;
const BOOKINGS_FILE = path.join(process.cwd(), "bookings.json");
const CALENDAR_TOKEN_FILE = path.join(process.cwd(), "calendar-token.json");

interface CalendarTokenData {
  accessToken: string;
  linkedEmail?: string;
  updatedAt?: string;
}

// Helper to load calendar token config
function getCalendarToken(): CalendarTokenData | null {
  try {
    if (fs.existsSync(CALENDAR_TOKEN_FILE)) {
      return JSON.parse(fs.readFileSync(CALENDAR_TOKEN_FILE, "utf-8"));
    }
  } catch (err) {
    console.error("Error reading calendar token:", err);
  }
  return null;
}

// Helper to save calendar token config
function saveCalendarToken(data: CalendarTokenData): void {
  try {
    fs.writeFileSync(CALENDAR_TOKEN_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving calendar token:", err);
  }
}

const CLOSED_DATES_FILE = path.join(process.cwd(), "closed-dates.json");

interface ClosedDateBackup {
  date: string;
  reason?: string;
  createdAt: string;
}

function getLocalClosedDates(): ClosedDateBackup[] {
  try {
    if (fs.existsSync(CLOSED_DATES_FILE)) {
      return JSON.parse(fs.readFileSync(CLOSED_DATES_FILE, "utf-8"));
    }
  } catch (err) {
    console.error("Error reading closed-dates file:", err);
  }
  return [];
}

function saveLocalClosedDates(data: ClosedDateBackup[]): void {
  try {
    fs.writeFileSync(CLOSED_DATES_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving closed-dates file:", err);
  }
}

const SITE_NOTICE_FILE = path.join(process.cwd(), "site-notice.json");

function getLocalSiteNotice(): SiteNotice | null {
  try {
    if (fs.existsSync(SITE_NOTICE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SITE_NOTICE_FILE, "utf-8"));
      if (parsed && typeof parsed.text === "string" && parsed.text.trim().length > 0) {
        return { text: parsed.text.trim(), updatedAt: parsed.updatedAt || "" };
      }
    }
  } catch (err) {
    console.error("Error reading site-notice file:", err);
  }
  return null;
}

function saveLocalSiteNotice(notice: SiteNotice | null): void {
  try {
    if (!notice || !notice.text.trim()) {
      if (fs.existsSync(SITE_NOTICE_FILE)) {
        fs.unlinkSync(SITE_NOTICE_FILE);
      }
    } else {
      fs.writeFileSync(SITE_NOTICE_FILE, JSON.stringify(notice, null, 2), "utf-8");
    }
  } catch (err) {
    console.error("Error saving site-notice file:", err);
  }
}

// Helper to map slot to start/end date-times for SAST
function getSlotTimes(dateStr: string, slotStr: string) {
  const startDateTime = `${dateStr}T${slotStr}:00`;
  const endTimes: Record<string, string> = {
    "09:00": "09:45",
    "09:45": "10:30",
    "10:30": "11:15",
    "11:15": "12:00",
    "12:00": "12:45",
    "12:45": "13:30",
    "13:30": "14:15",
    "14:15": "15:00",
  };
  const endTimeStr = endTimes[slotStr] || "15:00";
  const endDateTime = `${dateStr}T${endTimeStr}:00`;
  return { startDateTime, endDateTime };
}

// Google Calendar event creation helper
async function syncBookingToGoogleCalendar(booking: Booking): Promise<string | null> {
  const tokenData = getCalendarToken();
  if (!tokenData || !tokenData.accessToken) {
    console.log("No Google Calendar access token found on server. Skipping auto-sync.");
    return null;
  }

  const { startDateTime, endDateTime } = getSlotTimes(booking.date, booking.slot);
  const bikeDetails = booking.bikeType === "Mixed"
    ? `${booking.pitBikeQty || 0} Pit Bikes, ${booking.quadBikeQty || 0} Quad Bikes`
    : `${booking.quantity} Unit(s)`;

  const description = `
Rider Name: ${booking.name}
Phone: ${booking.phone}
Email: ${booking.email}
Reference ID: ${booking.id}
Vehicle Type: ${booking.bikeType} ${booking.packageName ? `(${booking.packageName})` : ''}
Details: ${bikeDetails}
Total Price: R${booking.amount}
Payment Status: ${booking.paid ? "PAID" : "PENDING"}
Created: ${booking.createdAt}
  `.trim();

  const eventPayload = {
    summary: `🏍️ RIX Track: ${booking.name} (${booking.bikeType})`,
    description: description,
    location: "Rix Compound, Stellenbosch, South Africa",
    start: {
      dateTime: startDateTime,
      timeZone: "Africa/Johannesburg"
    },
    end: {
      dateTime: endDateTime,
      timeZone: "Africa/Johannesburg"
    },
    reminders: {
      useDefault: true
    }
  };

  try {
    const response = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${tokenData.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(eventPayload)
    });

    if (!response.ok) {
      const errBody = await response.text();
      console.error(`Google Calendar API error: ${response.status} - ${errBody}`);
      return null;
    }

    const data = (await response.json()) as any;
    return data.id || null;
  } catch (err) {
    console.error("Failed to sync booking to Google Calendar:", err);
    return null;
  }
}

// Google Calendar event update helper
async function updateCalendarEvent(booking: Booking): Promise<boolean> {
  if (!booking.calendarEventId) return false;

  const tokenData = getCalendarToken();
  if (!tokenData || !tokenData.accessToken) {
    return false;
  }

  const { startDateTime, endDateTime } = getSlotTimes(booking.date, booking.slot);
  const bikeDetails = booking.bikeType === "Mixed"
    ? `${booking.pitBikeQty || 0} Pit Bikes, ${booking.quadBikeQty || 0} Quad Bikes`
    : `${booking.quantity} Unit(s)`;

  const description = `
Rider Name: ${booking.name}
Phone: ${booking.phone}
Email: ${booking.email}
Reference ID: ${booking.id}
Vehicle Type: ${booking.bikeType} ${booking.packageName ? `(${booking.packageName})` : ''}
Details: ${bikeDetails}
Total Price: R${booking.amount}
Payment Status: ${booking.paid ? "PAID" : "PENDING"}
Created: ${booking.createdAt}
  `.trim();

  const eventPayload = {
    summary: `🏍️ RIX Track: ${booking.name} (${booking.bikeType})`,
    description: description,
    location: "Rix Compound, Stellenbosch, South Africa",
    start: {
      dateTime: startDateTime,
      timeZone: "Africa/Johannesburg"
    },
    end: {
      dateTime: endDateTime,
      timeZone: "Africa/Johannesburg"
    },
    reminders: {
      useDefault: true
    }
  };

  try {
    const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${booking.calendarEventId}`, {
      method: "PUT",
      headers: {
        "Authorization": `Bearer ${tokenData.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(eventPayload)
    });

    return response.ok;
  } catch (err) {
    console.error("Failed to update Google Calendar event:", err);
    return false;
  }
}

// Google Calendar event deletion helper
async function deleteCalendarEvent(calendarEventId: string): Promise<boolean> {
  const tokenData = getCalendarToken();
  if (!tokenData || !tokenData.accessToken) {
    return false;
  }

  try {
    const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${calendarEventId}`, {
      method: "DELETE",
      headers: {
        "Authorization": `Bearer ${tokenData.accessToken}`
      }
    });

    return response.ok || response.status === 404;
  } catch (err) {
    console.error("Failed to delete Google Calendar event:", err);
    return false;
  }
}

// Helper to send email confirmation
async function sendConfirmationEmail(booking: Booking) {
  const gmailUser = process.env.GMAIL_USER || "rixcompound@gmail.com";
  const gmailPass = process.env.GMAIL_APP_PASSWORD;

  if (!gmailPass) {
    console.warn(
      `[EMAIL WARNING] GMAIL_APP_PASSWORD environment variable is not configured. Email confirmation to ${booking.email} was skipped. To enable, configure GMAIL_APP_PASSWORD in settings.`
    );
    return;
  }

  // Create transporter using standard Gmail SMTP settings
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: gmailUser,
      pass: gmailPass,
    },
  });

  const bikeDetails = booking.bikeType === "Mixed"
    ? `${booking.pitBikeQty || 0} Pit Bikes, ${booking.quadBikeQty || 0} Quad Bikes`
    : `${booking.quantity} Unit(s)`;

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; background-color: #0c0c0c; color: #ffffff; padding: 30px; border-radius: 16px; max-width: 500px; margin: auto; border: 2px solid #222;">
      <div style="text-align: center; border-bottom: 2px solid #ff8c00; padding-bottom: 15px; margin-bottom: 20px;">
        <span style="font-size: 11px; font-weight: bold; color: #ff8c00; letter-spacing: 2px;">RIX COMPOUND ADMISSION PASS</span>
        <h2 style="margin: 5px 0 0; font-size: 24px; color: #ffffff; font-style: italic; font-weight: 900;">RIX<span style="color: #ff8c00;">COMPOUND</span></h2>
      </div>
      
      <div style="background-color: #161616; padding: 15px; border-radius: 10px; margin-bottom: 20px; border: 1px solid #333;">
        <table style="width: 100%; border-collapse: collapse;">
          <tr>
            <td style="padding: 5px 0; font-size: 11px; color: #888; text-transform: uppercase;">Booking Reference</td>
            <td style="padding: 5px 0; font-size: 11px; color: #888; text-transform: uppercase; text-align: right;">Rider Name</td>
          </tr>
          <tr>
            <td style="font-size: 18px; font-weight: bold; font-family: monospace; color: #ff8c00;">${booking.id}</td>
            <td style="font-size: 14px; font-weight: bold; color: #ffffff; text-align: right;">${booking.name}</td>
          </tr>
        </table>
      </div>

      <div style="font-size: 13px; line-height: 1.6; margin-bottom: 20px;">
        <p style="margin: 10px 0;"><strong style="color: #ff8c00;">📅 Date:</strong> ${new Date(booking.date).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
        <p style="margin: 10px 0;"><strong style="color: #ff8c00;">⏰ Time Slot:</strong> ${booking.slot} (45-Minute Session)</p>
        <p style="margin: 10px 0;"><strong style="color: #ff8c00;">🏍️ Rental Info:</strong> ${booking.packageName || booking.bikeType} (${bikeDetails})</p>
        <p style="margin: 10px 0;"><strong style="color: #ff8c00;">📍 Location:</strong> Protea Farms, Bottelary Road, Cape Town</p>
        <p style="margin: 10px 0;"><strong style="color: #ff8c00;">💳 Amount Paid:</strong> R${booking.amount.toLocaleString()}</p>
      </div>

      <div style="background-color: #251c0c; border: 1px solid #ea9a0b; padding: 12px; border-radius: 8px; font-size: 11px; color: #eab308; margin-bottom: 25px;">
        <strong>⚠️ ADMISSION WARNING:</strong> No beginners permitted. Competent off-road riding experience is strictly mandatory. Under 14 riders must be accompanied by a guardian passenger on ATV rentals.
      </div>

      <div style="text-align: center; font-size: 11px; color: #666; border-top: 1px solid #222; padding-top: 15px;">
        <p style="margin: 5px 0;">Please bring a printed or digital copy of this email to the entrance.</p>
        <p style="margin: 5px 0;">&copy; 2026 Rix Compound. Cape Town, South Africa.</p>
      </div>
    </div>
  `;

  const mailOptions = {
    from: `"Rix Compound" <${gmailUser}>`,
    to: booking.email,
    cc: gmailUser, // Send copy to the owner as well!
    subject: `🏍️ Booking Confirmation: Reference ${booking.id} - Rix Compound`,
    html: htmlContent,
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[EMAIL SUCCESS] Confirmation email sent to ${booking.email} for Booking ${booking.id}. MessageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[EMAIL ERROR] Failed to send confirmation email to ${booking.email}:`, err);
  }
}

// Helper to compare phone numbers across different local/international formats
function comparePhones(phoneA: string, phoneB: string): boolean {
  const digitsA = phoneA ? phoneA.replace(/[^0-9]/g, '') : '';
  const digitsB = phoneB ? phoneB.replace(/[^0-9]/g, '') : '';
  if (!digitsA || !digitsB) return false;
  if (digitsA === digitsB) return true;
  const last9A = digitsA.slice(-9);
  const last9B = digitsB.slice(-9);
  if (last9A.length === 9 && last9B.length === 9 && last9A === last9B) {
    return true;
  }
  return false;
}

// Helper to load bookings
function getBookings(): Booking[] {
  try {
    if (!fs.existsSync(BOOKINGS_FILE)) {
      fs.writeFileSync(BOOKINGS_FILE, JSON.stringify([], null, 2));
      return [];
    }
    const data = fs.readFileSync(BOOKINGS_FILE, "utf-8");
    return JSON.parse(data);
  } catch (err) {
    console.error("Error reading bookings file:", err);
    return [];
  }
}

// Helper to save bookings
function saveBookings(bookings: Booking[]): void {
  try {
    fs.writeFileSync(BOOKINGS_FILE, JSON.stringify(bookings, null, 2));
  } catch (err) {
    console.error("Error writing bookings file:", err);
  }
}

// Helper to generate a standardized iCalendar (.ics) feed
function generateICSFeed(bookings: Booking[]): string {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rix Compound//Bookings Feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Rix Compound Bookings",
    "X-WR-TIMEZONE:Africa/Johannesburg",
    "REFRESH-INTERVAL;VALUE=DURATION:PT15M",
    "X-PUBLISHED-TTL:PT15M"
  ];

  for (const b of bookings) {
    if (!b.date || (!b.slot && (!b.slots || b.slots.length === 0))) continue;

    // Parse list of slots (supports array or comma-separated string)
    let slotList: string[] = [];
    if (Array.isArray(b.slots) && b.slots.length > 0) {
      slotList = b.slots.map(s => s.trim()).filter(Boolean);
    } else if (b.slot) {
      slotList = b.slot.split(",").map(s => s.trim()).filter(Boolean);
    }
    if (slotList.length === 0) {
      slotList = ["09:00"];
    }
    slotList.sort();

    const firstSlot = slotList[0];
    const lastSlot = slotList[slotList.length - 1];

    const [startH, startM] = (firstSlot || "09:00").split(":").map(Number);
    const [lastH, lastM] = (lastSlot || firstSlot || "09:00").split(":").map(Number);

    // Slot duration for the final slot
    // Go Karts & Mini Bikes are 15-min slots; standard adult pit bikes / quad bikes are 30-45 mins
    let finalSlotDurationMins = 15;
    if (b.bikeType === "PitBike" || b.bikeType === "QuadBike") {
      finalSlotDurationMins = 30;
    } else if (b.bikeType === "GroupPackage") {
      finalSlotDurationMins = 45;
    }

    const [year, month, day] = b.date.split("-").map(Number);
    if (!year || !month || !day || isNaN(startH) || isNaN(startM) || isNaN(lastH) || isNaN(lastM)) {
      continue;
    }

    // SAST is UTC+2 (no daylight savings). Convert SAST -> UTC by subtracting 2 hours
    const startUtcDate = new Date(Date.UTC(year, month - 1, day, startH - 2, startM, 0));
    const endUtcDate = new Date(Date.UTC(year, month - 1, day, lastH - 2, lastM + finalSlotDurationMins, 0));

    const formatUtcString = (d: Date): string => {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(d.getUTCDate()).padStart(2, "0");
      const hh = String(d.getUTCHours()).padStart(2, "0");
      const mm = String(d.getUTCMinutes()).padStart(2, "0");
      const ss = String(d.getUTCSeconds()).padStart(2, "0");
      return `${y}${m}${dd}T${hh}${mm}${ss}Z`;
    };

    const cleanStart = formatUtcString(startUtcDate);
    const cleanEnd = formatUtcString(endUtcDate);

    // Build human-friendly vehicle detail summary
    const vehicleParts: string[] = [];
    if (b.goKartQty) vehicleParts.push(`${b.goKartQty} Go Kart(s)`);
    if (b.miniBikeQty) vehicleParts.push(`${b.miniBikeQty} Mini Bike(s)`);
    if (b.pitBikeQty) vehicleParts.push(`${b.pitBikeQty} Pit Bike(s)`);
    if (b.quadBikeQty) vehicleParts.push(`${b.quadBikeQty} Quad Bike(s)`);
    if (vehicleParts.length === 0) {
      if (b.quantity) {
        vehicleParts.push(`${b.quantity} ${b.bikeType || "Vehicle"}(s)`);
      } else {
        vehicleParts.push(b.bikeType || "Track Session");
      }
    }
    const vehicleSummary = vehicleParts.join(", ");

    const escapeText = (str: string) => {
      if (!str) return "";
      return str
        .replace(/\\/g, "\\\\")
        .replace(/,/g, "\\,")
        .replace(/;/g, "\\;")
        .replace(/\n/g, "\\n");
    };

    const isPaid = b.paid === true || (b as any).paid === "true" || ((b.paymentStatus || "").toUpperCase() === "COMPLETE");
    const paymentLabel = isPaid ? "PAID" : "PENDING (UNPAID)";

    const description = [
      `Rider Name: ${b.name}`,
      `Phone: ${b.phone}`,
      `Email: ${b.email}`,
      b.idNumber ? `ID Number: ${b.idNumber}` : "",
      `Reference ID: ${b.id}`,
      `Vehicles: ${vehicleSummary}`,
      `Time Slots: ${slotList.join(", ")}`,
      `Total Price: R${b.amount}`,
      `Payment Status: ${paymentLabel}`,
      `Created At: ${b.createdAt}`
    ].filter(Boolean).map(escapeText).join("\\n");

    const uid = `${b.id || Math.random().toString(36).substring(2)}@rixcompound.co.za`;

    // Strict ISO 8601 UTC timestamp for DTSTAMP
    let dtstamp = "20260101T000000Z";
    if (b.createdAt) {
      try {
        const dateObj = new Date(b.createdAt);
        if (!isNaN(dateObj.getTime())) {
          dtstamp = formatUtcString(dateObj);
        }
      } catch (e) {
        // fallback
      }
    }

    const statusBadge = isPaid ? "✅ PAID" : "⏳ UNPAID";
    const eventSummary = `🏍️ ${statusBadge}: ${escapeText(b.name)} (${escapeText(vehicleSummary)})`;

    ics.push("BEGIN:VEVENT");
    ics.push(`UID:${uid}`);
    ics.push(`DTSTAMP:${dtstamp}`);
    ics.push(`DTSTART:${cleanStart}`);
    ics.push(`DTEND:${cleanEnd}`);
    ics.push(`SUMMARY:${eventSummary}`);
    ics.push(`DESCRIPTION:${description}`);
    ics.push("LOCATION:Rix Compound\\, Stellenbosch\\, South Africa");
    ics.push("STATUS:CONFIRMED");
    ics.push("END:VEVENT");
  }

  ics.push("END:VCALENDAR");
  return ics.join("\r\n");
}

async function startServer() {
  const app = express();

  // Parse JSON and form-urlencoded payloads (Payfast sends form URL encoded data for ITN)
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Allowlist of trusted frontend origins (GitHub Pages + custom domain + current app origin)
  const isAllowedFrontendOrigin = (origin?: string): string | null => {
    if (!origin || typeof origin !== "string") return null;
    const normalized = origin.trim().replace(/\/+$/, "");
    const allowedExact = new Set<string>([
      "https://irphoto.co.za",
      "https://www.irphoto.co.za",
      "https://rixcompound.co.za",
      "https://www.rixcompound.co.za",
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ]);
    if (process.env.APP_URL) {
      allowedExact.add(process.env.APP_URL.trim().replace(/\/+$/, ""));
    }
    if (allowedExact.has(normalized)) {
      return normalized;
    }
    if (/^https:\/\/[a-zA-Z0-9-]+\.github\.io$/.test(normalized)) {
      return normalized;
    }
    return null;
  };

  // Scoped CORS support for API routes when frontend is served from GitHub Pages or custom domain
  app.use("/api", (req, res, next) => {
    const allowedOrigin = isAllowedFrontendOrigin(req.headers.origin);
    if (allowedOrigin) {
      res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    }
    if (req.method === "OPTIONS" && req.path !== "/calendar.ics") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // API Routes

  // Public calendar feed (iCalendar format)
  app.options("/api/calendar.ics", (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.sendStatus(200);
  });

  app.get("/api/calendar.ics", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="rix-bookings.ics"');
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    try {
      const bookings = await getAllBookingsDirect();
      const icsContent = generateICSFeed(bookings as any);
      res.send(icsContent);
    } catch (err) {
      console.warn("Firestore fetch for ICS failed, using local file backup:", err);
      const bookings = getBookings();
      const icsContent = generateICSFeed(bookings);
      res.send(icsContent);
    }
  });

  // Get availability for a specific date
  // Live YR (MET Norway) weather endpoint
  app.get("/api/weather", async (req, res) => {
    const { date } = req.query;
    if (!date || typeof date !== "string") {
      res.status(400).json({ error: "Date parameter is required" });
      return;
    }

    try {
      const response = await fetch(
        "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=-33.9321&lon=18.8602",
        {
          headers: {
            "User-Agent": "RixCompoundApp/1.0 (https://rixcompound.co.za; contact@rixcompound.co.za)"
          }
        }
      );

      if (!response.ok) {
        res.json({ date, available: false, message: "Weather forecast unavailable" });
        return;
      }

      const metData = (await response.json()) as any;
      if (!metData || !metData.properties || !metData.properties.timeseries) {
        res.json({ date, available: false, message: "Weather forecast data unavailable" });
        return;
      }

      const timeseries: any[] = metData.properties.timeseries;

      // Filter entries for target date in local SAST (UTC+2)
      const dateEntries = timeseries.filter(item => {
        const itemUtc = new Date(item.time);
        const sastTime = new Date(itemUtc.getTime() + 2 * 60 * 60 * 1000);
        const yyyy = sastTime.getUTCFullYear();
        const mm = String(sastTime.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(sastTime.getUTCDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}` === date;
      });

      if (dateEntries.length === 0) {
        res.json({
          date,
          available: false,
          message: "Live Yr.no forecast available up to 10 days in advance"
        });
        return;
      }

      // Daytime entries (08:00 - 16:00 SAST)
      const daytimeEntries = dateEntries.filter(item => {
        const sastTime = new Date(new Date(item.time).getTime() + 2 * 60 * 60 * 1000);
        const hour = sastTime.getUTCHours();
        return hour >= 8 && hour <= 16;
      });

      const entriesToUse = daytimeEntries.length > 0 ? daytimeEntries : dateEntries;

      let maxTemp = -999;
      let minTemp = 999;
      let maxRainProb = 0;
      let totalPrecipMm = 0;
      let symbolCode = "clearsky_day";

      const parseSymbol = (code: string) => {
        const lowerCode = (code || "").toLowerCase();
        if (lowerCode.includes("thunder")) {
          return { condition: "Thunderstorm", iconType: "thunder" as const };
        } else if (lowerCode.includes("rain") || lowerCode.includes("sleet") || lowerCode.includes("shower")) {
          return {
            condition: lowerCode.includes("heavy") ? "Heavy Rain" : lowerCode.includes("light") ? "Light Rain" : "Rain Showers",
            iconType: "rain" as const
          };
        } else if (lowerCode.includes("cloud") || lowerCode.includes("fog")) {
          return {
            condition: lowerCode.includes("partly") ? "Partly Cloudy" : "Cloudy",
            iconType: "cloudy" as const
          };
        } else {
          return { condition: "Sunny", iconType: "sunny" as const };
        }
      };

      const hourlyMap: Record<string, { temp: number; rainProb: number; precipMm: number; condition: string; iconType: "sunny" | "cloudy" | "rain" | "thunder" }> = {};

      dateEntries.forEach(entry => {
        const sastTime = new Date(new Date(entry.time).getTime() + 2 * 60 * 60 * 1000);
        const hour = sastTime.getUTCHours();
        const details = entry.data?.instant?.details;

        if (details && typeof details.air_temperature === "number") {
          const temp = Math.round(details.air_temperature);
          if (temp > maxTemp) maxTemp = temp;
          if (temp < minTemp) minTemp = temp;

          const next1 = entry.data?.next_1_hours;
          const next6 = entry.data?.next_6_hours;
          const sym = next1?.summary?.symbol_code || next6?.summary?.symbol_code || "clearsky_day";
          const rainProb = Math.round(next1?.details?.probability_of_precipitation ?? next6?.details?.probability_of_precipitation ?? 0);
          const precipMm = Number((next1?.details?.precipitation_amount ?? next6?.details?.precipitation_amount ?? 0).toFixed(1));
          const { condition, iconType } = parseSymbol(sym);

          if (hour >= 7 && hour <= 18) {
            maxRainProb = Math.max(maxRainProb, rainProb);
            totalPrecipMm += precipMm;
            symbolCode = sym;
          }

          hourlyMap[hour.toString()] = {
            temp,
            rainProb,
            precipMm,
            condition,
            iconType
          };
        }
      });

      if (maxTemp === -999) {
        maxTemp = 22;
        minTemp = 12;
      }

      const { condition, iconType } = parseSymbol(symbolCode);

      res.json({
        date,
        available: true,
        tempMax: Math.round(maxTemp),
        tempMin: Math.round(minTemp),
        temperature: Math.round(maxTemp),
        precipitationMm: Number(totalPrecipMm.toFixed(1)),
        rainPercentage: Math.round(maxRainProb),
        symbolCode,
        condition,
        iconType,
        hourly: hourlyMap,
        source: "Yr.no (MET Norway)"
      });
    } catch (err) {
      console.error("Error fetching weather from MET Norway:", err);
      res.json({ date, available: false, message: "Weather service unavailable" });
    }
  });

  app.get("/api/availability", async (req, res) => {
    const { date } = req.query;
    if (!date || typeof date !== "string") {
      res.status(400).json({ error: "Date parameter is required" });
      return;
    }

    // Check if date is closed first
    let closedList: { date: string }[] = [];
    try {
      closedList = await getClosedDatesDirect();
    } catch (err) {
      closedList = getLocalClosedDates();
    }
    const isDateClosed = closedList.some(c => c.date === date);
    if (isDateClosed) {
      const slots = ["09:00", "09:45", "10:30", "11:15", "12:00", "12:45", "13:30", "14:15"];
      const emptyMap: Record<string, { pitbikes: number; quadbikes: number }> = {};
      slots.forEach(slot => {
        emptyMap[slot] = { pitbikes: 0, quadbikes: 0 };
      });
      res.json(emptyMap);
      return;
    }

    try {
      const availabilityMap = await getAvailabilityDirect(date);
      res.json(availabilityMap);
    } catch (err) {
      console.warn("Firestore fetch for availability failed, using local file backup:", err);
      const bookings = getBookings();
      const dateBookings = bookings.filter((b) => {
        if (b.date !== date) return false;
        const isPaid = b.paid === true || (b as any).paid === "true" || ((b.paymentStatus || "").toUpperCase() === "COMPLETE");
        if (!isPaid) {
          const createdTime = parseSafeTime(b.createdAt);
          const now = Date.now();
          const holdDurationMs = 15 * 60 * 1000;
          if (now - createdTime > holdDurationMs) {
            return false;
          }
        }
        return true;
      });

      const standardSlots = [
        "09:00",
        "09:45",
        "10:30",
        "11:15",
        "12:00",
        "12:45",
        "13:30",
        "14:15",
      ];

      const kidsSlots = [
        "09:00", "09:15", "09:30", "09:45",
        "10:00", "10:15", "10:30", "10:45",
        "11:00", "11:15", "11:30", "11:45",
        "12:00", "12:15", "12:30", "12:45",
        "13:00", "13:15", "13:30", "13:45",
        "14:00", "14:15", "14:30", "14:45"
      ];

      const [year, month, day] = date.split("-").map(Number);
      const dayOfWeek = new Date(year, month - 1, day).getDay();

      const availabilityMap: Record<string, { pitbikes: number; quadbikes: number; gokarts: number; minibikes: number }> = {};

      // 1. Initialize Standard 45-min slots
      standardSlots.forEach((slot) => {
        if (dayOfWeek === 0 && slot === "14:15") return;
        availabilityMap[slot] = { pitbikes: 10, quadbikes: 3, gokarts: 0, minibikes: 0 };
      });

      // 2. Initialize Kids 15-min slots
      kidsSlots.forEach((slot) => {
        if (dayOfWeek === 0 && (slot === "14:30" || slot === "14:45")) return;
        if (!availabilityMap[slot]) {
          availabilityMap[slot] = { pitbikes: 0, quadbikes: 0, gokarts: 4, minibikes: 2 };
        } else {
          availabilityMap[slot].gokarts = 4;
          availabilityMap[slot].minibikes = 2;
        }
      });

      // Deduct bookings (supports multi-slot b.slots or b.slot)
      dateBookings.forEach((b: any) => {
        const bookedSlots: string[] = Array.isArray(b.slots) && b.slots.length > 0
          ? b.slots
          : (b.slot ? b.slot.split(',').map((s: string) => s.trim()).filter(Boolean) : []);

        let bPit = 0;
        let bQuad = 0;
        let bKart = 0;
        let bMini = 0;

        if (b.bikeType === "PitBike") {
          bPit += b.quantity;
        } else if (b.bikeType === "QuadBike") {
          bQuad += b.quantity;
        } else if (b.bikeType === "GoKart") {
          bKart += b.quantity;
        } else if (b.bikeType === "MiniBike") {
          bMini += b.quantity;
        } else if (b.bikeType === "GroupPackage") {
          if (b.quantity >= 10) {
            bPit += 10;
          } else {
            bPit += b.quantity;
          }
        } else if (b.bikeType === "Mixed") {
          bPit += b.pitBikeQty || 0;
          bQuad += b.quadBikeQty || 0;
          bKart += b.goKartQty || 0;
          bMini += b.miniBikeQty || 0;
        }

        bookedSlots.forEach((slot) => {
          if (availabilityMap[slot]) {
            availabilityMap[slot].pitbikes = Math.max(0, availabilityMap[slot].pitbikes - bPit);
            availabilityMap[slot].quadbikes = Math.max(0, availabilityMap[slot].quadbikes - bQuad);
            availabilityMap[slot].gokarts = Math.max(0, availabilityMap[slot].gokarts - bKart);
            availabilityMap[slot].minibikes = Math.max(0, availabilityMap[slot].minibikes - bMini);
          }
        });
      });

      res.json(availabilityMap);
    }
  });

  // Create a pending booking
  app.post("/api/bookings", async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { name, email, phone, date, slot, bikeType, packageName, quantity, amount } = body;

      if (!name || !email || !phone || !date || !slot || !bikeType || quantity === undefined || !amount) {
        res.status(400).json({ error: "Missing required booking details" });
        return;
      }

      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        res.status(400).json({ error: "Invalid booking date format." });
        return;
      }

      const requestedSlots: string[] = Array.isArray(body.slots) && body.slots.length > 0 
        ? body.slots 
        : (typeof slot === "string" ? slot.split(',').map((s: string) => s.trim()).filter(Boolean) : []);

      if (requestedSlots.length === 0) {
        res.status(400).json({ error: "Please select at least one time slot." });
        return;
      }

      // Validate Sunday maximum time constraint (closes 2:30 PM)
      const [year, month, day] = date.split("-").map(Number);
    const dayOfWeek = new Date(year, month - 1, day).getDay();
    for (const s of requestedSlots) {
      if (dayOfWeek === 0 && (s === "14:15" || s === "14:30" || s === "14:45")) {
        res.status(400).json({ error: `Slot ${s} is not available on Sundays as the track closes at 2:30 PM maximum.` });
        return;
      }
    }

    // Check if date is closed first
    let closedList: { date: string }[] = [];
    try {
      closedList = await getClosedDatesDirect();
    } catch (err) {
      closedList = getLocalClosedDates();
    }
    const isDateClosed = closedList.some(c => c.date === date);
    if (isDateClosed) {
      res.status(400).json({ error: "The selected date is closed for track operations. Please select another date." });
      return;
    }

    // Double check availability for each requested slot
    const bookings = getBookings();
    for (const checkSlot of requestedSlots) {
      const dateBookings = bookings.filter((b) => {
        if (b.date !== date) return false;
        const bSlots: string[] = Array.isArray(b.slots) && b.slots.length > 0 
          ? b.slots 
          : (b.slot ? b.slot.split(',').map((s: string) => s.trim()) : []);
        if (!bSlots.includes(checkSlot)) return false;
        const isPaid = b.paid === true || (b as any).paid === "true" || ((b.paymentStatus || "").toUpperCase() === "COMPLETE");
        if (isPaid) return true;
        const createdTime = parseSafeTime(b.createdAt);
        const now = Date.now();
        const holdDurationMs = 15 * 60 * 1000;
        return now - createdTime < holdDurationMs;
      });
      
      let bookedPitbikes = 0;
      let bookedQuadbikes = 0;
      let bookedGokarts = 0;
      let bookedMinibikes = 0;

      dateBookings.forEach((b: any) => {
        if (b.bikeType === "PitBike") {
          bookedPitbikes += b.quantity;
        } else if (b.bikeType === "QuadBike") {
          bookedQuadbikes += b.quantity;
        } else if (b.bikeType === "GoKart") {
          bookedGokarts += b.quantity;
        } else if (b.bikeType === "MiniBike") {
          bookedMinibikes += b.quantity;
        } else if (b.bikeType === "GroupPackage") {
          if (b.quantity >= 10) {
            bookedPitbikes += 10;
          } else {
            bookedPitbikes += b.quantity;
          }
        } else if (b.bikeType === "Mixed") {
          bookedPitbikes += b.pitBikeQty || 0;
          bookedQuadbikes += b.quadBikeQty || 0;
          bookedGokarts += b.goKartQty || 0;
          bookedMinibikes += b.miniBikeQty || 0;
        }
      });

      const availPitbikes = Math.max(0, 10 - bookedPitbikes);
      const availQuadbikes = Math.max(0, 3 - bookedQuadbikes);
      const availGokarts = Math.max(0, 4 - bookedGokarts);
      const availMinibikes = Math.max(0, 2 - bookedMinibikes);

      if (bikeType === "Mixed") {
        const pbQty = Number(req.body.pitBikeQty || 0);
        const qbQty = Number(req.body.quadBikeQty || 0);
        const gkQty = Number(req.body.goKartQty || 0);
        const mbQty = Number(req.body.miniBikeQty || 0);
        if (pbQty === 0 && qbQty === 0 && gkQty === 0 && mbQty === 0) {
          res.status(400).json({ error: "Please select at least one vehicle to book." });
          return;
        }
        if (pbQty > availPitbikes) {
          res.status(400).json({ error: `Not enough pit bikes available for slot ${checkSlot}. Only ${availPitbikes} remaining.` });
          return;
        }
        if (qbQty > availQuadbikes) {
          res.status(400).json({ error: `Not enough quad bikes available for slot ${checkSlot}. Only ${availQuadbikes} remaining.` });
          return;
        }
        if (gkQty > availGokarts) {
          res.status(400).json({ error: `Not enough go karts available for slot ${checkSlot}. Only ${availGokarts} remaining.` });
          return;
        }
        if (mbQty > availMinibikes) {
          res.status(400).json({ error: `Not enough mini bikes available for slot ${checkSlot}. Only ${availMinibikes} remaining.` });
          return;
        }
      } else {
        const q = Number(quantity);
        if (bikeType === "PitBike" && q > availPitbikes) {
          res.status(400).json({ error: `Not enough pit bikes available for slot ${checkSlot}. Only ${availPitbikes} remaining.` });
          return;
        } else if (bikeType === "QuadBike" && q > availQuadbikes) {
          res.status(400).json({ error: `Not enough quad bikes available for slot ${checkSlot}. Only ${availQuadbikes} remaining.` });
          return;
        } else if (bikeType === "GoKart" && q > availGokarts) {
          res.status(400).json({ error: `Not enough go karts available for slot ${checkSlot}. Only ${availGokarts} remaining.` });
          return;
        } else if (bikeType === "MiniBike" && q > availMinibikes) {
          res.status(400).json({ error: `Not enough mini bikes available for slot ${checkSlot}. Only ${availMinibikes} remaining.` });
          return;
        } else if (bikeType === "GroupPackage") {
          if (q >= 10 && availPitbikes < 10) {
            res.status(400).json({ error: `The track does not have full 10-bike capacity available for slot ${checkSlot}.` });
            return;
          } else if (availPitbikes < q) {
            res.status(400).json({ error: `The track does not have enough capacity for ${q} group bikes for slot ${checkSlot}.` });
            return;
          }
        }
      }
    }

    const gkQty = Number(req.body.goKartQty || 0);
    const mbQty = Number(req.body.miniBikeQty || 0);
    const pbQty = Number(req.body.pitBikeQty || 0);
    const qbQty = Number(req.body.quadBikeQty || 0);

    let canonicalAmount = Number(amount);
    if (bikeType === "Mixed" && pbQty === 0 && qbQty === 0 && (gkQty > 0 || mbQty > 0)) {
      canonicalAmount = 280 * (gkQty + mbQty) * requestedSlots.length;
    }

    if (!Number.isFinite(canonicalAmount) || canonicalAmount <= 0) {
      res.status(400).json({ error: "Invalid booking amount." });
      return;
    }

    // Generate custom booking ID
    const bookingId = `BK-${Math.floor(100000 + Math.random() * 900000)}`;

    const newBooking: Booking = {
      id: bookingId,
      name,
      email,
      phone,
      idNumber: req.body.idNumber ? String(req.body.idNumber).trim() : undefined,
      date,
      slot: requestedSlots.join(', '),
      slots: requestedSlots,
      bikeType,
      packageName,
      quantity: Number(quantity),
      pitBikeQty: pbQty || undefined,
      quadBikeQty: qbQty || undefined,
      goKartQty: gkQty || undefined,
      miniBikeQty: mbQty || undefined,
      amount: canonicalAmount,
      paid: false,
      createdAt: new Date().toISOString(),
    };

    bookings.push(newBooking);
    saveBookings(bookings);

    // Persist to Firestore from API
    try {
      await createBookingDirect(bookingId, newBooking);
    } catch (fsErr) {
      console.warn("Saving to Firestore from backend API failed on creation:", fsErr);
    }

    // Sync to Google Calendar in background (non-blocking)
    syncBookingToGoogleCalendar(newBooking).then((eventId) => {
      if (eventId) {
        const latestBookings = getBookings();
        const bIdx = latestBookings.findIndex((b) => b.id === bookingId);
        if (bIdx !== -1) {
          latestBookings[bIdx].calendarEventId = eventId;
          latestBookings[bIdx].syncedToCalendar = true;
          saveBookings(latestBookings);
        }
      }
    }).catch((err) => console.error("Auto sync to Google Calendar error:", err));

      res.status(201).json(newBooking);
    } catch (err: any) {
      console.error("Unhandled error in POST /api/bookings:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: err?.message || "Failed to create booking on server." });
      }
    }
  });

  // Retrieve a booking by ID
  app.get("/api/bookings/:id", async (req, res) => {
    const { id } = req.params;
    try {
      const booking = await getBookingDirect(id);
      if (booking) {
        // sync to local just in case
        const localBookings = getBookings();
        if (!localBookings.some(b => b.id === id)) {
          localBookings.push(booking as any);
          saveBookings(localBookings);
        }
        res.json(booking);
        return;
      }
    } catch (err) {
      console.warn("Firestore fetch booking by ID failed, using local backup:", err);
    }

    const bookings = getBookings();
    const booking = bookings.find((b) => b.id === id);

    if (!booking) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }

    res.json(booking);
  });

  // Explicitly release an unpaid 5-minute checkout hold
  app.post("/api/bookings/:id/release-hold", async (req, res) => {
    const { id } = req.params;
    let bookings = getBookings();
    const bIndex = bookings.findIndex((b) => b.id === id);
    if (bIndex !== -1 && !bookings[bIndex].paid) {
      bookings.splice(bIndex, 1);
      saveBookings(bookings);
      try {
        const { doc, deleteDoc } = await import("firebase/firestore");
        const { db } = await import("./src/lib/firebase");
        await deleteDoc(doc(db, "bookings", id));
      } catch (fsErr) {
        console.warn("Firestore delete on release-hold failed:", fsErr);
      }
      res.json({ success: true, message: "Checkout hold released immediately" });
      return;
    }
    res.json({ success: false, message: "Booking not found or already marked paid" });
  });

  // Retrieve bookings by ID Number, Booking ID, email, or phone
  app.get("/api/my-bookings", async (req, res) => {
    const { idNumber, email, phone, id } = req.query;
    if (!idNumber && !email && !phone && !id) {
      res.status(400).json({ error: "Search query parameter (idNumber, email, phone, or id) is required" });
      return;
    }

    let results: Booking[] = [];

    // Local function to match search query
    const matchBooking = (b: any) => {
      // ONLY return paid bookings (ensuring paid bookings stay permanently visible)
      const isPaid = b.paid === true || (b as any).paid === "true" || ((b.paymentStatus || "").toUpperCase() === "COMPLETE");
      if (!isPaid) return false;

      const qIdNum = idNumber ? (idNumber as string).trim().toLowerCase() : '';
      const qId = id ? (id as string).trim().toLowerCase() : '';

      if (qIdNum) {
        if (b.idNumber && b.idNumber.toLowerCase().trim() === qIdNum) return true;
        if (b.id && b.id.toLowerCase().trim() === qIdNum) return true;
      }
      if (qId) {
        if (b.id && b.id.toLowerCase().trim() === qId) return true;
        if (b.idNumber && b.idNumber.toLowerCase().trim() === qId) return true;
      }
      if (email && b.email && b.email.toLowerCase().trim() === (email as string).trim().toLowerCase()) return true;
      if (phone && b.phone && comparePhones(b.phone, phone as string)) return true;
      return false;
    };

    try {
      // Merge Firestore and local backup bookings for high availability
      const allBookings = await getAllBookingsDirect();
      const localBookings = getBookings();
      
      const combinedMap = new Map<string, any>();
      localBookings.forEach((b) => combinedMap.set(b.id, b));
      allBookings.forEach((b: any) => {
        if (b && b.id) {
          combinedMap.set(b.id, b);
        }
      });
      
      const combined = Array.from(combinedMap.values());
      results = combined.filter(matchBooking);
    } catch (err) {
      console.warn("Firestore fetch all bookings for search failed, using local backup:", err);
      const bookings = getBookings();
      results = bookings.filter(matchBooking);
    }

    res.json(results);
  });

  // PayFast configuration & signature helpers
  const getPayfastConfig = () => {
    const merchantId = (process.env.PAYFAST_MERCHANT_ID || "37096219").trim();
    const merchantKey = (process.env.PAYFAST_MERCHANT_KEY || "").trim();
    const passphrase = (process.env.PAYFAST_PASSPHRASE || "").trim();
    const explicitMode = (process.env.PAYFAST_MODE || "").trim().toLowerCase();
    const isSandbox = explicitMode === "sandbox" || (!explicitMode && merchantId.startsWith("100"));
    const payfastBaseUrl = isSandbox ? "https://sandbox.payfast.co.za" : "https://www.payfast.co.za";
    return { merchantId, merchantKey, passphrase, isSandbox, payfastBaseUrl };
  };

  const payfastEncode = (str: string) =>
    encodeURIComponent(str.trim())
      .replace(/%20/g, "+")
      .replace(/!/g, "%21")
      .replace(/'/g, "%27")
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29")
      .replace(/\*/g, "%2A");

  const computePayfastSignature = (entries: [string, string][], passphrase?: string) => {
    let pfOutput = entries
      .filter(([, val]) => val !== undefined && val !== null && val.trim() !== "")
      .map(([key, val]) => `${key}=${payfastEncode(val)}`)
      .join("&");

    if (passphrase && passphrase.trim() !== "") {
      pfOutput += `&passphrase=${payfastEncode(passphrase)}`;
    }

    return crypto.createHash("md5").update(pfOutput).digest("hex");
  };

  // Prepare signed PayFast checkout payload on the server
  app.post("/api/payfast/checkout", async (req, res) => {
    try {
      const rawBookingId = req.body?.bookingId;
      if (typeof rawBookingId !== "string" || !rawBookingId.trim()) {
        res.status(400).json({ error: "A valid bookingId is required." });
        return;
      }
      const bookingId = rawBookingId.trim();

      const { merchantId, merchantKey, passphrase, payfastBaseUrl } = getPayfastConfig();
      if (!merchantId || !merchantKey) {
        res.status(503).json({
          error: "PayFast merchant key is not configured on the server. Please add PAYFAST_MERCHANT_KEY (and PAYFAST_PASSPHRASE) in Settings -> Secrets."
        });
        return;
      }

      let booking: Booking | null = null;
      try {
        const fsBooking = await getBookingDirect(bookingId);
        if (fsBooking) {
          booking = fsBooking as any;
        }
      } catch (err) {
        console.warn("Firestore lookup in /api/payfast/checkout failed:", err);
      }

      if (!booking) {
        const localBookings = getBookings();
        booking = localBookings.find((b) => b.id === bookingId) || null;
      }

      if (!booking) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      const isPaid = booking.paid === true || (booking as any).paid === "true" || ((booking.paymentStatus || "").toUpperCase() === "COMPLETE");
      if (isPaid) {
        res.status(400).json({ error: "This booking has already been paid." });
        return;
      }

      const forwardedProto = ((req.headers["x-forwarded-proto"] as string) || req.protocol || "https").split(",")[0].trim();
      const forwardedHost = ((req.headers["x-forwarded-host"] as string) || req.get("host") || "").split(",")[0].trim();
      const safeProto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : "https";
      const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(forwardedHost);
      const backendOrigin = forwardedHost && !isLocalHost && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(forwardedHost)
        ? `${safeProto}://${forwardedHost}`
        : (process.env.APP_URL || (forwardedHost ? `${safeProto}://${forwardedHost}` : "http://localhost:3000")).replace(/\/+$/, "");

      const frontendOrigin = isAllowedFrontendOrigin(req.headers.origin) || backendOrigin;

      const nameParts = (booking.name || "").trim().split(/\s+/);
      const firstName = nameParts[0] || "Guest";
      const lastName = nameParts.slice(1).join(" ") || "Rider";

      // Canonical PayFast Custom Integration field order
      const rawFields: [string, string][] = [
        ["merchant_id", merchantId],
        ["merchant_key", merchantKey],
        ["return_url", `${frontendOrigin}/?page=ticket&bookingId=${encodeURIComponent(booking.id)}`],
        ["cancel_url", `${frontendOrigin}/?page=booking`],
        ["notify_url", `${backendOrigin}/api/payfast-itn`],
        ["name_first", firstName],
        ["name_last", lastName],
        ["email_address", (booking.email || "").trim()],
        ["m_payment_id", booking.id],
        ["amount", Number(booking.amount).toFixed(2)],
        ["item_name", `Rix Compound Booking - ${booking.date} (${booking.slot})`.slice(0, 100)],
      ];

      const activeFields: [string, string][] = rawFields
        .filter(([, val]) => val !== undefined && val !== null && val.trim() !== "")
        .map(([key, val]) => [key, val.trim()]);

      const signature = computePayfastSignature(activeFields, passphrase);

      res.json({
        actionUrl: `${payfastBaseUrl}/eng/process`,
        fields: activeFields,
        signature,
      });
    } catch (err: any) {
      console.error("Unhandled error in POST /api/payfast/checkout:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: err?.message || "Failed to prepare PayFast checkout." });
      }
    }
  });

  // Confirm booking (admin-authorized manual confirmation only)
  app.post("/api/bookings/:id/confirm", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized. Payment confirmation requires PayFast ITN or admin authorization." });
      return;
    }
    const { id } = req.params;
    
    let booking: Booking | null = null;
    let wasAlreadyPaid = false;

    // Try loading from Firestore first
    try {
      const fsBooking = await getBookingDirect(id);
      if (fsBooking) {
        booking = fsBooking as any;
        wasAlreadyPaid = fsBooking.paid;
      }
    } catch (err) {
      console.warn("Firestore fetch booking for confirmation failed, using local backup:", err);
    }

    const bookings = getBookings();
    const localIdx = bookings.findIndex((b) => b.id === id);

    if (!booking && localIdx === -1) {
      const fallbackData = req.body && (req.body.bookingData || (req.body.name ? req.body : null));
      if (fallbackData) {
        booking = {
          ...fallbackData,
          id: id,
          paid: true,
          paymentStatus: "COMPLETE",
          confirmedAt: new Date().toISOString(),
          createdAt: fallbackData.createdAt || new Date().toISOString()
        } as Booking;
        try {
          await createBookingDirect(id, booking);
        } catch (fsErr) {
          console.warn("Failed saving restored booking to Firestore:", fsErr);
        }
        bookings.push(booking);
        saveBookings(bookings);
      } else {
        res.status(404).json({ error: "Booking not found" });
        return;
      }
    } else if (booking) {
      // If found in Firestore, mark as paid
      booking.paid = true;
      (booking as any).paymentStatus = "COMPLETE";
      (booking as any).confirmedAt = new Date().toISOString();
      try {
        await createBookingDirect(id, booking);
      } catch (err) {
        console.error("Failed to save confirmed booking to Firestore:", err);
      }
      // Sync local file too
      if (localIdx !== -1) {
        bookings[localIdx].paid = true;
        (bookings[localIdx] as any).paymentStatus = "COMPLETE";
        saveBookings(bookings);
      } else {
        bookings.push(booking);
        saveBookings(bookings);
      }
    } else if (localIdx !== -1) {
      // Fallback: only local booking found
      wasAlreadyPaid = bookings[localIdx].paid;
      bookings[localIdx].paid = true;
      (bookings[localIdx] as any).paymentStatus = "COMPLETE";
      saveBookings(bookings);
      booking = bookings[localIdx];
      try {
        await createBookingDirect(id, booking);
      } catch (err) {
        console.error("Failed to sync confirmed local booking to Firestore:", err);
      }
    }

    const confirmedBooking = booking || bookings[localIdx];

    // Send confirmation email if newly paid
    if (!wasAlreadyPaid) {
      sendConfirmationEmail(confirmedBooking).catch((err) =>
        console.error("Error sending confirmation email:", err)
      );
    }

    // Sync status update on Google Calendar in background
    if (confirmedBooking.calendarEventId) {
      updateCalendarEvent(confirmedBooking).catch((err) => console.error("Error updating calendar event on confirm:", err));
    } else {
      syncBookingToGoogleCalendar(confirmedBooking).then((eventId) => {
        if (eventId) {
          const latestBookings = getBookings();
          const bIdx = latestBookings.findIndex((b) => b.id === id);
          if (bIdx !== -1) {
            latestBookings[bIdx].calendarEventId = eventId;
            latestBookings[bIdx].syncedToCalendar = true;
            saveBookings(latestBookings);
          }
          // Also update Firestore
          getBookingDirect(id).then(fsB => {
            if (fsB) {
              fsB.calendarEventId = eventId;
              fsB.syncedToCalendar = true;
              createBookingDirect(id, fsB);
            }
          }).catch(e => console.error("Error syncing Firestore calendar details:", e));
        }
      }).catch((err) => console.error("Error syncing calendar event on confirm:", err));
    }

    res.json({ success: true, booking: confirmedBooking });
  });

  // Helper to validate admin credentials with trimming and case-insensitivity
  const isAdminAuthorized = (username: any, passcode: any): boolean => {
    return username?.toString().trim().toLowerCase() === "igor rix" && passcode?.toString().trim() === "compoundrix.20";
  };

  // Admin: Get all bookings (passcode protected)
  app.get("/api/admin/bookings", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized. Incorrect admin credentials." });
      return;
    }

    try {
      const bookings = await getAllBookingsDirect();
      // Synchronize back to local backup file just in case
      saveBookings(bookings as any);
      
      const sortedBookings = [...bookings].sort((a, b) => {
        const dateCompare = b.date.localeCompare(a.date);
        if (dateCompare !== 0) return dateCompare;
        return b.slot.localeCompare(a.slot);
      });
      res.json(sortedBookings);
    } catch (err) {
      console.warn("Firestore fetch for admin bookings failed, using local file backup:", err);
      const bookings = getBookings();
      const sortedBookings = [...bookings].sort((a, b) => {
        const dateCompare = b.date.localeCompare(a.date);
        if (dateCompare !== 0) return dateCompare;
        return b.slot.localeCompare(a.slot);
      });
      res.json(sortedBookings);
    }
  });

  // Admin: Create manual booking directly
  app.post("/api/admin/bookings", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized. Incorrect admin credentials." });
      return;
    }

    const { name, email, phone, date, slot, bikeType, packageName, quantity, pitBikeQty, quadBikeQty, amount, paid } = req.body;

    if (!name || !email || !phone || !date || !slot || !bikeType || amount === undefined) {
      res.status(400).json({ error: "Missing required booking details." });
      return;
    }

    const bookingId = `BK-ADM-${Math.floor(100000 + Math.random() * 900000)}`;

    const newBooking: Booking = {
      id: bookingId,
      name,
      email,
      phone,
      idNumber: req.body.idNumber ? String(req.body.idNumber).trim() : undefined,
      date,
      slot,
      bikeType,
      packageName: packageName || (bikeType === 'GroupPackage' ? 'Group Package' : `${bikeType} Booking`),
      quantity: Number(quantity || 1),
      pitBikeQty: pitBikeQty !== undefined ? Number(pitBikeQty) : undefined,
      quadBikeQty: quadBikeQty !== undefined ? Number(quadBikeQty) : undefined,
      amount: Number(amount),
      paid: paid !== undefined ? Boolean(paid) : true,
      createdAt: new Date().toISOString(),
    };

    const bookings = getBookings();
    bookings.push(newBooking);
    saveBookings(bookings);

    try {
      await createBookingDirect(bookingId, newBooking);
    } catch (fsErr) {
      console.warn("Firestore save for admin manual booking failed:", fsErr);
    }

    syncBookingToGoogleCalendar(newBooking).then((eventId) => {
      if (eventId) {
        const latestBookings = getBookings();
        const bIdx = latestBookings.findIndex((b) => b.id === bookingId);
        if (bIdx !== -1) {
          latestBookings[bIdx].calendarEventId = eventId;
          latestBookings[bIdx].syncedToCalendar = true;
          saveBookings(latestBookings);
        }
      }
    }).catch(err => console.warn("Calendar sync failed for admin booking:", err));

    res.json({ success: true, booking: newBooking });
  });

  // Admin: Toggle paid status of a booking
  app.post("/api/admin/bookings/:id/toggle-paid", async (req, res) => {
    const { username, passcode } = req.query;
    const { id } = req.params;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    let booking: Booking | null = null;
    try {
      const fsBooking = await getBookingDirect(id);
      if (fsBooking) {
        booking = fsBooking as any;
      }
    } catch (err) {
      console.warn("Firestore fetch for toggle-paid failed:", err);
    }

    const bookings = getBookings();
    const idx = bookings.findIndex((b) => b.id === id);

    if (!booking && idx === -1) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }

    if (booking) {
      booking.paid = !booking.paid;
      try {
        await createBookingDirect(id, booking);
      } catch (err) {
        console.error("Failed to update Firestore on toggle-paid:", err);
      }
      if (idx !== -1) {
        bookings[idx].paid = booking.paid;
        saveBookings(bookings);
      } else {
        bookings.push(booking);
        saveBookings(bookings);
      }
    } else {
      bookings[idx].paid = !bookings[idx].paid;
      saveBookings(bookings);
      booking = bookings[idx];
    }

    // Sync status update on Google Calendar in background
    if (booking.calendarEventId) {
      updateCalendarEvent(booking).catch((err) => console.error("Error updating calendar event on toggle:", err));
    } else {
      syncBookingToGoogleCalendar(booking).then((eventId) => {
        if (eventId) {
          const latestBookings = getBookings();
          const bIdx = latestBookings.findIndex((b) => b.id === id);
          if (bIdx !== -1) {
            latestBookings[bIdx].calendarEventId = eventId;
            latestBookings[bIdx].syncedToCalendar = true;
            saveBookings(latestBookings);
          }
          getBookingDirect(id).then(fsB => {
            if (fsB) {
              fsB.calendarEventId = eventId;
              fsB.syncedToCalendar = true;
              createBookingDirect(id, fsB);
            }
          }).catch(e => console.error("Error syncing Firestore calendar details:", e));
        }
      }).catch((err) => console.error("Error syncing calendar event on toggle:", err));
    }

    res.json({ success: true, booking });
  });

  // Admin: Delete a booking
  app.post("/api/admin/bookings/:id/delete", async (req, res) => {
    const { username, passcode } = req.query;
    const { id } = req.params;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    let bookingToDelete: Booking | null = null;
    try {
      const fsBooking = await getBookingDirect(id);
      if (fsBooking) {
        bookingToDelete = fsBooking as any;
        const { doc, deleteDoc } = await import("firebase/firestore");
        const { db } = await import("./src/lib/firebase");
        const docRef = doc(db, 'bookings', id);
        await deleteDoc(docRef);
      }
    } catch (err) {
      console.warn("Firestore booking delete failed, falling back:", err);
    }

    const bookings = getBookings();
    if (!bookingToDelete) {
      bookingToDelete = bookings.find((b) => b.id === id) || null;
    }
    const filtered = bookings.filter((b) => b.id !== id);
    saveBookings(filtered);

    // Delete calendar event in background if it exists
    if (bookingToDelete && bookingToDelete.calendarEventId) {
      deleteCalendarEvent(bookingToDelete.calendarEventId).catch((err) =>
        console.error("Error deleting calendar event:", err)
      );
    }

    res.json({ success: true });
  });

  // PayFast AWS IP addresses whitelist (as per Payfast Network infrastructure)
  const PAYFAST_AWS_IPS = [
    "3.163.236.237", "3.163.238.237", "3.163.251.237",
    "3.163.232.237", "3.163.241.237", "3.163.245.237",
    "3.163.248.237", "3.163.234.237", "3.163.237.237",
    "3.163.243.237", "3.163.247.237", "3.163.242.237",
    "3.163.244.237", "3.163.249.237", "3.163.252.237",
    "3.163.235.237", "3.163.239.237", "3.163.250.237",
    "3.163.233.237", "3.163.246.237", "3.163.240.237"
  ];

  // Payfast ITN endpoint (verifies merchant_id, MD5 signature, gross amount, and PayFast server validation)
  app.post("/api/payfast-itn", async (req, res) => {
    const rawForwarded = req.headers["x-forwarded-for"];
    const clientIp = (typeof rawForwarded === "string" ? rawForwarded.split(",")[0] : req.socket.remoteAddress || "").trim();
    const isWhitelisted = PAYFAST_AWS_IPS.includes(clientIp);

    const { merchantId: configuredMerchantId, passphrase, payfastBaseUrl } = getPayfastConfig();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { m_payment_id, payment_status, merchant_id, amount_gross, signature } = body;

    console.log(`[Payfast ITN] Received payload from IP ${clientIp} (whitelisted AWS IP: ${isWhitelisted}) for ${m_payment_id || "unknown"}`);

    if (!m_payment_id || typeof m_payment_id !== "string") {
      res.status(400).send("No payment ID provided");
      return;
    }

    if (!merchant_id || String(merchant_id).trim() !== configuredMerchantId) {
      console.warn(`[Payfast ITN] Rejected: merchant_id ${merchant_id} does not match configured ${configuredMerchantId}`);
      res.status(400).send("Invalid merchant_id");
      return;
    }

    if (!signature || typeof signature !== "string") {
      console.warn("[Payfast ITN] Rejected: missing signature");
      res.status(400).send("Missing signature");
      return;
    }

    // Verify ITN MD5 signature (check received key order and sorted order)
    const receivedEntries: [string, string][] = Object.entries(body)
      .filter(([key, val]) => key !== "signature" && val !== undefined && val !== null && String(val).trim() !== "")
      .map(([key, val]) => [key, String(val).trim()]);

    const sortedEntries: [string, string][] = [...receivedEntries].sort(([a], [b]) => a.localeCompare(b));
    const expectedSigOrdered = computePayfastSignature(receivedEntries, passphrase);
    const expectedSigSorted = computePayfastSignature(sortedEntries, passphrase);
    const normalizedSig = signature.trim().toLowerCase();

    if (normalizedSig !== expectedSigOrdered && normalizedSig !== expectedSigSorted) {
      console.warn(`[Payfast ITN] Rejected: signature mismatch for booking ${m_payment_id}`);
      res.status(400).send("Signature mismatch");
      return;
    }

    // Server-to-server validation against PayFast (/eng/query/validate)
    const validationBody = receivedEntries
      .map(([key, val]) => `${key}=${payfastEncode(val)}`)
      .join("&");

    try {
      const validateRes = await fetch(`${payfastBaseUrl}/eng/query/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: validationBody,
        signal: AbortSignal.timeout(8000),
      });
      const validateText = (await validateRes.text()).trim();
      if (!validateRes.ok || validateText !== "VALID") {
        console.warn(`[Payfast ITN] Rejected by PayFast validation server (${validateRes.status}): ${validateText}`);
        res.status(400).send("Invalid PayFast transaction");
        return;
      }
    } catch (validateErr) {
      console.error("[Payfast ITN] Server validation request failed:", validateErr);
      res.status(502).send("Unable to validate PayFast transaction");
      return;
    }

    let booking: Booking | null = null;
    try {
      const fsBooking = await getBookingDirect(m_payment_id);
      if (fsBooking) {
        booking = fsBooking as any;
      }
    } catch (err) {
      console.warn("Firestore fetch in ITN failed:", err);
    }

    const bookings = getBookings();
    const localIdx = bookings.findIndex((b) => b.id === m_payment_id);

    if (!booking && localIdx === -1) {
      res.status(404).send("Booking not found");
      return;
    }

    const targetBooking = booking || bookings[localIdx];
    const parsedGross = parseFloat(String(amount_gross ?? ""));
    if (!Number.isFinite(parsedGross) || Math.abs(parsedGross - Number(targetBooking.amount)) > 0.01) {
      console.warn(`[Payfast ITN] Rejected: amount_gross ${amount_gross} does not match booking amount ${targetBooking.amount}`);
      res.status(400).send("Amount mismatch");
      return;
    }

    // Check for payment_status === 'COMPLETE' (case-insensitive)
    const normalizedStatus = (payment_status || "").toString().trim().toUpperCase();
    if (normalizedStatus === "COMPLETE" || normalizedStatus === "PAID" || normalizedStatus === "SUCCESS") {
      let wasAlreadyPaid = false;
      if (booking) {
        wasAlreadyPaid = booking.paid;
        booking.paid = true;
        (booking as any).paymentStatus = "COMPLETE";
        (booking as any).confirmedAt = new Date().toISOString();
        try {
          await createBookingDirect(m_payment_id, booking);
        } catch (err) {
          console.error("Failed to update Firestore on Payfast ITN complete:", err);
        }
        if (localIdx !== -1) {
          bookings[localIdx].paid = true;
          (bookings[localIdx] as any).paymentStatus = "COMPLETE";
          saveBookings(bookings);
        } else {
          bookings.push(booking);
          saveBookings(bookings);
        }
      } else {
        wasAlreadyPaid = bookings[localIdx].paid;
        bookings[localIdx].paid = true;
        (bookings[localIdx] as any).paymentStatus = "COMPLETE";
        saveBookings(bookings);
        booking = bookings[localIdx];
      }

      console.log(`Booking ${m_payment_id} successfully marked as PAID via Payfast ITN.`);

      // Send confirmation email if newly paid
      if (!wasAlreadyPaid) {
        sendConfirmationEmail(booking).catch((err) =>
          console.error("Error sending confirmation email on ITN:", err)
        );
      }

      // Sync status update on Google Calendar in background
      if (booking.calendarEventId) {
        updateCalendarEvent(booking).catch((err) =>
          console.error("Error updating calendar event on ITN:", err)
        );
      } else {
        syncBookingToGoogleCalendar(booking).then((eventId) => {
          if (eventId) {
            const latestBookings = getBookings();
            const bIdx = latestBookings.findIndex((b) => b.id === m_payment_id);
            if (bIdx !== -1) {
              latestBookings[bIdx].calendarEventId = eventId;
              latestBookings[bIdx].syncedToCalendar = true;
              saveBookings(latestBookings);
            }
            getBookingDirect(m_payment_id).then(fsB => {
              if (fsB) {
                fsB.calendarEventId = eventId;
                fsB.syncedToCalendar = true;
                createBookingDirect(m_payment_id, fsB);
              }
            }).catch(e => console.error("Error syncing Firestore calendar details:", e));
          }
        }).catch((err) => console.error("Error syncing calendar event on ITN:", err));
      }
    }

    // Payfast expects an HTTP 200 OK response
    res.status(200).send("OK");
  });

  // Public: Get all closed dates
  app.get("/api/closed-dates", async (req, res) => {
    try {
      const closedList = await getClosedDatesDirect();
      // Sync to local backup in the background
      saveLocalClosedDates(closedList);
      res.json(closedList);
    } catch (err) {
      console.warn("Firestore closed-dates fetch failed, using local backup:", err);
      res.json(getLocalClosedDates());
    }
  });

  // Admin: Get all closed dates
  app.get("/api/admin/closed-dates", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const closedList = await getClosedDatesDirect();
      saveLocalClosedDates(closedList);
      res.json(closedList);
    } catch (err) {
      console.warn("Firestore closed-dates fetch failed in admin, using local backup:", err);
      res.json(getLocalClosedDates());
    }
  });

  // Helper to generate list of dates in YYYY-MM-DD format between two date strings (inclusive) using UTC to prevent timezone shifts
  function getDatesInRange(startStr: string, endStr: string): string[] {
    const dates: string[] = [];
    const startParts = startStr.split("-").map(Number);
    const endParts = endStr.split("-").map(Number);

    if (startParts.length !== 3 || endParts.length !== 3) {
      return [startStr];
    }

    const start = new Date(Date.UTC(startParts[0], startParts[1] - 1, startParts[2]));
    const end = new Date(Date.UTC(endParts[0], endParts[1] - 1, endParts[2]));

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return [startStr];
    }

    const cursor = new Date(start);
    while (cursor <= end) {
      const yyyy = cursor.getUTCFullYear();
      const mm = String(cursor.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(cursor.getUTCDate()).padStart(2, "0");
      dates.push(`${yyyy}-${mm}-${dd}`);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return dates;
  }

  // Admin: Close a day
  app.post("/api/admin/closed-dates", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const { date, startDate, endDate, reason } = req.body;
    const start = startDate || date;
    const end = endDate || startDate || date;

    if (!start) {
      res.status(400).json({ error: "Start Date (or date) is required" });
      return;
    }

    const datesToClose = getDatesInRange(start, end);

    try {
      for (const d of datesToClose) {
        try {
          await addClosedDateDirect(d, reason);
        } catch (err) {
          console.warn(`Firestore addClosedDateDirect failed for date ${d}:`, err);
        }
      }
    } catch (err) {
      console.error("Firestore batch add closed dates failed:", err);
    }

    try {
      // Update local backup
      const local = getLocalClosedDates();
      const filtered = local.filter((c) => !datesToClose.includes(c.date));
      for (const d of datesToClose) {
        filtered.push({ date: d, reason: reason || "", createdAt: new Date().toISOString() });
      }
      saveLocalClosedDates(filtered);

      res.json({ success: true, dates: datesToClose });
    } catch (err: any) {
      console.error("Failed to close dates locally:", err);
      res.status(500).json({ error: `Failed to close dates: ${err.message || err}` });
    }
  });

  // Admin: Open/remove a closed day
  app.post("/api/admin/closed-dates/delete", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const { date } = req.body;
    if (!date) {
      res.status(400).json({ error: "Date is required" });
      return;
    }

    try {
      await removeClosedDateDirect(date);
    } catch (err) {
      console.warn("Firestore removeClosedDateDirect failed, falling back to local JSON backup:", err);
    }

    try {
      // Update local backup
      const local = getLocalClosedDates();
      const filtered = local.filter((c) => c.date !== date);
      saveLocalClosedDates(filtered);

      res.json({ success: true, date });
    } catch (err: any) {
      console.error("Failed to delete closed date locally:", err);
      res.status(500).json({ error: `Failed to remove closed date: ${err.message || err}` });
    }
  });

  // Public: Get active website top notice
  app.get("/api/notice", async (req, res) => {
    try {
      const notice = await getNoticeDirect();
      saveLocalSiteNotice(notice);
      res.json({ notice });
    } catch (err) {
      console.warn("Firestore fetch for site notice failed, using local backup:", err);
      res.json({ notice: getLocalSiteNotice() });
    }
  });

  // Admin: Publish or update website top notice
  app.post("/api/admin/notice", async (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const rawText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!rawText) {
      // Empty notice acts as deletion
      try {
        await deleteNoticeDirect();
      } catch (err) {
        console.warn("Firestore deleteNoticeDirect failed:", err);
      }
      saveLocalSiteNotice(null);
      res.json({ success: true, notice: null });
      return;
    }

    const noticePayload: SiteNotice = {
      text: rawText.slice(0, 500),
      updatedAt: new Date().toISOString()
    };

    try {
      await saveNoticeDirect(noticePayload.text);
    } catch (err) {
      console.warn("Firestore saveNoticeDirect failed, saving to local backup:", err);
    }

    saveLocalSiteNotice(noticePayload);
    res.json({ success: true, notice: noticePayload });
  });

  // Admin: Delete website top notice
  const handleDeleteNotice = async (req: express.Request, res: express.Response) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      await deleteNoticeDirect();
    } catch (err) {
      console.warn("Firestore deleteNoticeDirect failed:", err);
    }

    saveLocalSiteNotice(null);
    res.json({ success: true, notice: null });
  };

  app.delete("/api/admin/notice", handleDeleteNotice);
  app.post("/api/admin/notice/delete", handleDeleteNotice);

  // Admin: Get Google Calendar Integration status
  app.get("/api/admin/calendar-status", (req, res) => {
    const { username, passcode } = req.query;
    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const tokenData = getCalendarToken();
    if (!tokenData || !tokenData.accessToken) {
      res.json({ linked: false });
    } else {
      res.json({
        linked: true,
        linkedEmail: tokenData.linkedEmail,
        updatedAt: tokenData.updatedAt
      });
    }
  });

  // Admin: Link or refresh owner's Google Calendar OAuth token
  app.post("/api/admin/set-calendar-token", (req, res) => {
    const { username, passcode } = req.query;
    const { accessToken, linkedEmail } = req.body;

    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    if (!accessToken) {
      res.status(400).json({ error: "Access token is required" });
      return;
    }

    const tokenData: CalendarTokenData = {
      accessToken,
      linkedEmail: linkedEmail || "Owner Account",
      updatedAt: new Date().toISOString()
    };

    saveCalendarToken(tokenData);

    // Sync all currently unsynced bookings to Google Calendar in the background
    const bookings = getBookings();
    const unsynced = bookings.filter((b) => !b.syncedToCalendar);

    let syncedCount = 0;
    if (unsynced.length > 0) {
      Promise.all(
        unsynced.map(async (b) => {
          try {
            const eventId = await syncBookingToGoogleCalendar(b);
            if (eventId) {
              b.calendarEventId = eventId;
              b.syncedToCalendar = true;
              syncedCount++;
            }
          } catch (e) {
            console.error(`Failed to bulk sync booking ${b.id}:`, e);
          }
        })
      ).then(() => {
        if (syncedCount > 0) {
          saveBookings(bookings);
          console.log(`Bulk synced ${syncedCount} bookings to Google Calendar.`);
        }
      });
    }

    res.json({ success: true, syncedCount });
  });

  // Admin: Manually force sync a single booking to Google Calendar
  app.post("/api/admin/bookings/:id/sync-calendar", async (req, res) => {
    const { username, passcode } = req.query;
    const { id } = req.params;

    if (!isAdminAuthorized(username, passcode)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const bookings = getBookings();
    const idx = bookings.findIndex((b) => b.id === id);
    if (idx === -1) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }

    const booking = bookings[idx];
    try {
      let eventId: string | null = booking.calendarEventId || null;
      let success = false;

      if (eventId) {
        success = await updateCalendarEvent(booking);
        // If update failed (e.g. event deleted on Google side), retry by creating it new
        if (!success) {
          eventId = await syncBookingToGoogleCalendar(booking);
          success = !!eventId;
        }
      } else {
        eventId = await syncBookingToGoogleCalendar(booking);
        success = !!eventId;
      }

      if (success && eventId) {
        bookings[idx].calendarEventId = eventId;
        bookings[idx].syncedToCalendar = true;
        saveBookings(bookings);
        res.json({ success: true, booking: bookings[idx] });
      } else {
        res.status(500).json({ error: "Failed to sync event to Google Calendar. Verify that owner calendar is connected and active." });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Error syncing with Google Calendar" });
    }
  });

  // Vite or Production Static Asset Serving
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
