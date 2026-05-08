import express, { Request, Response } from "express";
import axios, { AxiosResponse } from "axios";
import FormData from "form-data";
import setCookie from "set-cookie-parser";
import dotenv from "dotenv";
import morgan from "morgan";

dotenv.config();

const app = express();
app.use(express.json());
app.use(morgan("combined"));

const BASE_URL = process.env.WCC_BASE_URL;
const USERNAME = process.env.WCC_USERNAME;
const PASSWORD = process.env.WCC_PASSWORD;

async function login(): Promise<string> {
  const params = new URLSearchParams();
  params.append("j_username", USERNAME || "");
  params.append("j_password", PASSWORD || "");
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

  const cookie = setCookie
    .parse(rawCookies)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");

  return cookie;
}

async function getIdcToken(cookie: string): Promise<string> {
  const response = await axios.get(
    `${BASE_URL}/cs/idcplg?IdcService=PING_SERVER&IsJson=1`,
    {
      headers: { Cookie: cookie },
    },
  );
  const token = response.data?.LocalData?.idcToken;
  if (!token) throw new Error("Failed to retrieve idcToken");
  return token;
}

async function downloadStream(
  url: string,
  cookie: string,
): Promise<AxiosResponse<any>> {
  return axios.get(url, {
    responseType: "stream",
    headers: { Cookie: cookie },
  });
}

app.post("/clone-wcc-document", async (req: Request, res: Response) => {
  const {
    primaryDocId,
    alternateDocPath,
    parentGUID,
    title,
    department,
    collaborators,
  } = req.body;

  if (!primaryDocId || !parentGUID) {
    console.log(`[${new Date().toISOString()}] Missing required fields`);
    return res
      .status(400)
      .json({ error: "primaryDocId and parentGUID are required" });
  }

  try {
    // 1️⃣ Login
    console.log(`[${new Date().toISOString()}] Starting login...`);
    const cookie = await login();
    console.log(`[${new Date().toISOString()}] Login successful. Cookie length: ${cookie.length}`);

    // 2️⃣ Get idcToken
    console.log(`[${new Date().toISOString()}] Retrieving idcToken...`);
    const idcToken = await getIdcToken(cookie);
    console.log(`[${new Date().toISOString()}] idcToken retrieved: ${idcToken}`);

    // 3️⃣ Build file URLs
    const primaryUrl = `${BASE_URL}/cs/idcplg?IdcService=GET_FILE&dID=${primaryDocId}&allowInterrupt=1`;
    console.log(`[${new Date().toISOString()}] Primary file URL: ${primaryUrl}`);

    const alternateUrl = alternateDocPath
      ? alternateDocPath.startsWith("http")
        ? alternateDocPath
        : `${BASE_URL}${alternateDocPath}`
      : null;
    if (alternateUrl) console.log(`[${new Date().toISOString()}] Alternate file URL: ${alternateUrl}`);

    // 4️⃣ Download files
    console.log(`[${new Date().toISOString()}] Downloading primary file...`);
    const [primaryStream, alternateStream] = await Promise.all([
      downloadStream(primaryUrl, cookie),
      alternateUrl ? downloadStream(alternateUrl, cookie) : Promise.resolve(null),
    ]);

    if (!primaryStream?.data) {
      throw new Error("Primary file download failed. Cannot check-in without it.");
    }
    console.log(`[${new Date().toISOString()}] Primary file downloaded successfully.`);
    if (alternateStream?.data) console.log(`[${new Date().toISOString()}] Alternate file downloaded successfully.`);
    else console.log(`[${new Date().toISOString()}] No alternate file to download.`);

    console.log(`[${new Date().toISOString()}] Building FormData for check-in...`);
    const form = new FormData();
    form.append("IdcService", "CHECKIN_UNIVERSAL");
    form.append("primaryFile", primaryStream.data, {
      filename: "primary.pdf",
      contentType: "application/pdf",
    });
    if (alternateStream?.data) {
      form.append("alternateFile", alternateStream.data, {
        filename: "alternate.md",
        contentType: "text/markdown",
      });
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

    console.log(`[${new Date().toISOString()}] Sending check-in request... ${form}`);
    const checkinResponse = await axios.post(`${BASE_URL}/cs/idcplg`, form, {
      headers: { ...form.getHeaders(), Cookie: cookie },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    const responseData = checkinResponse.data?.LocalData || {};
    console.log(`[${new Date().toISOString()}] Check-in response:`, {
      dDocName: responseData.dDocName,
      dDocTitle: responseData.dDocTitle,
      StatusMessage: responseData.StatusMessage,
    });

    res.json({
      status: "success",
      dDocName: responseData.dDocName,
      dDocTitle: responseData.dDocTitle,
      StatusMessage: responseData.StatusMessage,
    });
  } catch (error: any) {
    console.error(`[${new Date().toISOString()}] Error during checkin:`, error?.response?.data || error.message);
    res.status(500).json({ error: error?.response?.data || error.message });
  }
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(
    `[${new Date().toISOString()}] Server running on http://localhost:${PORT}`,
  );
});
