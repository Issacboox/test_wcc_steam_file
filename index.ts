import express, { Request, Response } from "express";
import axios from "axios";
import FormData from "form-data";
import fs from "fs";
import path from "path";
import os from "os";
import setCookie from "set-cookie-parser";
import dotenv from "dotenv";
import morgan from "morgan";

dotenv.config();

const app = express();
app.use(express.json());
app.use(morgan("combined"));

const BASE_URL = process.env.WCC_BASE_URL!;
const USERNAME = process.env.WCC_USERNAME!;
const PASSWORD = process.env.WCC_PASSWORD!;

async function login(): Promise<string> {
  const params = new URLSearchParams();
  params.append("j_username", USERNAME);
  params.append("j_password", PASSWORD);
  params.append("j_character_encoding", "UTF-8");
  params.append("IsJson", "1");

  const response = await axios.post(
    `${BASE_URL}/cs/login/j_security_check`,
    params,
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      maxRedirects: 0,
      validateStatus: () => true,
    },
  );

  const rawCookies = response.headers["set-cookie"];
  if (!rawCookies) throw new Error("Login failed: no Set-Cookie returned");

  return setCookie.parse(rawCookies).map(c => `${c.name}=${c.value}`).join("; ");
}

async function getIdcToken(cookie: string): Promise<string> {
  const response = await axios.get(
    `${BASE_URL}/cs/idcplg?IdcService=PING_SERVER&IsJson=1`,
    { headers: { Cookie: cookie } }
  );
  const token = response.data?.LocalData?.idcToken;
  if (!token) throw new Error("Failed to retrieve idcToken");
  return token;
}

async function downloadToTempFile(url: string, cookie: string, filename: string): Promise<string> {
  const tempPath = path.join(os.tmpdir(), filename);
  const writer = fs.createWriteStream(tempPath);

  const response = await axios.get(url, { responseType: "stream", headers: { Cookie: cookie } });
  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on("finish", () => resolve(tempPath));
    writer.on("error", reject);
  });
}

app.post("/clone-wcc-document", async (req: Request, res: Response) => {
  const { primaryDocId, alternateDocPath, parentGUID, title, department, collaborators } = req.body;

  if (!primaryDocId || !parentGUID) {
    return res.status(400).json({ error: "primaryDocId and parentGUID are required" });
  }

  let primaryTempFile = "";
  let alternateTempFile = "";

  try {
    console.log(`[${new Date().toISOString()}] Logging in...`);
    const cookie = await login();

    console.log(`[${new Date().toISOString()}] Retrieving idcToken...`);
    const idcToken = await getIdcToken(cookie);

    console.log(`[${new Date().toISOString()}] Downloading primary file to temp...`);
    const primaryUrl = `${BASE_URL}/cs/idcplg?IdcService=GET_FILE&dID=${primaryDocId}&allowInterrupt=1`;
    primaryTempFile = await downloadToTempFile(primaryUrl, cookie, `primary_${Date.now()}.pdf`);

    if (alternateDocPath) {
      console.log(`[${new Date().toISOString()}] Downloading alternate file to temp...`);
      const altUrl = alternateDocPath.startsWith("http") ? alternateDocPath : `${BASE_URL}${alternateDocPath}`;
      alternateTempFile = await downloadToTempFile(altUrl, cookie, `alternate_${Date.now()}.md`);
    }

    console.log(`[${new Date().toISOString()}] Building FormData for CHECKIN_UNIVERSAL...`);
    const form = new FormData();
    form.append("IdcService", "CHECKIN_UNIVERSAL");
    form.append("primaryFile", fs.createReadStream(primaryTempFile), { filename: "primary.pdf" });
    if (alternateTempFile) {
      form.append("alternateFile", fs.createReadStream(alternateTempFile), { filename: "alternate.md" });
    }

    form.append("dDocTitle", title || "Clone Document");
    form.append("dDocType", "Document");
    form.append("dSecurityGroup", "Public");
    form.append("dDocAuthor", USERNAME);
    form.append("fParentGUID", parentGUID);
    form.append("xDepartment", department || "Software Dev Department");
    form.append("xClbraAliasList", collaborators || "@CIVILENGIDEPT(R),@PEAGROUP(R)");
    form.append("idcToken", idcToken);
    form.append("IsJson", "1");

    console.log(`[${new Date().toISOString()}] Sending CHECKIN_UNIVERSAL request to WCC...`);
    const checkinResponse = await axios.post(`${BASE_URL}/cs/idcplg`, form, {
      headers: { ...form.getHeaders(), Cookie: cookie },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    const data = checkinResponse.data?.LocalData || {};
    console.log(`[${new Date().toISOString()}] CHECKIN_UNIVERSAL response:`, data);

    res.json({
      status: "success",
      dDocName: data.dDocName,
      dDocTitle: data.dDocTitle,
      StatusMessage: data.StatusMessage,
    });
  } catch (err: any) {
    console.error(`[${new Date().toISOString()}] Error during check-in:`, err?.response?.data || err.message);
    res.status(500).json({ error: err?.response?.data || err.message });
  } finally {
    // ลบ temp file
    if (primaryTempFile && fs.existsSync(primaryTempFile)) fs.unlinkSync(primaryTempFile);
    if (alternateTempFile && fs.existsSync(alternateTempFile)) fs.unlinkSync(alternateTempFile);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[${new Date().toISOString()}] Server running on http://localhost:${PORT}`));