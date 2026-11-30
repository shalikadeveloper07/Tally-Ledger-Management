const express = require("express");
const path = require("path");
const mongoose = require("mongoose");
const { connectDB, getCollection } = require("./config/db");

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.text({ type: "*/*" }));

// Enable CORS
app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS, PUT, DELETE");
    res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization");
    if (req.method === "OPTIONS") return res.sendStatus(200);
    console.log(`[REQ] ${req.method} ${req.url}`);
    next();
});

// Serve index.html on root
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});
app.get('/public/index.html', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});
app.use(express.static(__dirname));

// Helper: build flat bank fields (TransactionType, AccountNo, IfscCode, BankName, UpiId)
function buildBankFields(ProvideBankDetails, BankDetails, body = {}) {
    const txType = BankDetails?.TransactionType ?? body.TransactionType ?? "e-Fund Transfer";
    const accNo = BankDetails?.AccountNo ?? body.AccountNo ?? "";
    const ifsc = BankDetails?.IfscCode ?? body.IfscCode ?? "";
    const bName = BankDetails?.BankName ?? body.BankName ?? "";
    const upiId = BankDetails?.UpiId ?? body.UpiId ?? "";

    const isBankProvided = ProvideBankDetails === "Yes" || Boolean(accNo || bName || ifsc || upiId);
    if (!isBankProvided) {
        return {
            isBankProvided: false,
            bankFields: { TransactionType: "", AccountNo: "", IfscCode: "", BankName: "", UpiId: "" }
        };
    }

    return {
        isBankProvided: true,
        bankFields: {
            TransactionType: String(txType || "e-Fund Transfer").trim(),
            AccountNo: String(accNo).trim(),
            IfscCode: String(ifsc).trim().toUpperCase(),
            BankName: String(bName).trim(),
            UpiId: String(upiId).trim()
        }
    };
}

// ─── 1. ADD LEDGER ──────────────────
app.post('/api/ledger', async (req, res) => {
    try {
        const { Name, Parent, Address1, Address2, Address3, Address4, Address5,
            State, Country, Pincode, ProvideBankDetails, BankDetails,
            PanItNo, RegistrationType, GstUIn, isActive } = req.body;

        if (!Name || !Name.trim())
            return res.status(400).json({ success: false, message: "Ledger Name is required" });

        // Duplicate check (case-insensitive)
        const allDocs = await getCollection().find({}, { projection: { Name: 1 } }).toArray();
        const nameLower = Name.trim().toLowerCase();
        const dup = allDocs.find(d => d.Name && d.Name.trim().toLowerCase() === nameLower);
        if (dup)
            return res.status(409).json({ success: false, message: `Ledger "${Name.trim()}" already exists. Duplicate not allowed.` });

        const { isBankProvided, bankFields } = buildBankFields(ProvideBankDetails, BankDetails, req.body);
        const now = new Date();

        // Attach company details from latest tally_companies or request body
        const latestComp = await mongoose.connection.collection("tally_companies")
            .findOne({}, { sort: { updatedAt: -1, createdAt: -1 } });

        const companyName = String(req.body?.companyName ?? latestComp?.companyName ?? "").trim();
        const guid = String(req.body?.guid ?? latestComp?.guid ?? "").trim();
        const licenseNo = String(req.body?.licenseNo ?? latestComp?.licenseNo ?? "").trim();

        const newLedger = {
            Name: Name.trim(),
            companyName,
            guid,
            licenseNo,
            Parent: Parent ? Parent.trim() : "Sundry Debtors",
            Address1: Address1 ? Address1.trim() : "",
            Address2: Address2 ? Address2.trim() : "",
            Address3: Address3 ? Address3.trim() : "",
            Address4: Address4 ? Address4.trim() : "",
            Address5: Address5 ? Address5.trim() : "",
            State: State ? State.trim() : "",
            Country: Country ? Country.trim() : "India",
            Pincode: Pincode ? Pincode.trim() : "",
            ProvideBankDetails: isBankProvided ? "Yes" : "No",
            ...bankFields,
            PanItNo: PanItNo ? PanItNo.trim().toUpperCase() : "",
            RegistrationType: RegistrationType ? RegistrationType.trim() : "Regular",
            GstUIn: GstUIn ? GstUIn.trim().toUpperCase() : "",
            isActive: (isActive === false || isActive === 'false') ? false : true,
            createdAt: now
        };

        const result = await getCollection().insertOne(newLedger);
        console.log("Saved:", newLedger.Name);
        res.status(201).json({ success: true, message: "Ledger added successfully", data: { _id: result.insertedId, ...newLedger } });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ─── 2. GET ALL LEDGERS ─────────────
app.get('/api/ledger', async (req, res) => {
    try {
        const data = await getCollection()
            .find({}, { projection: { BankDetails: 0, BankDetailsHistory: 0, CrossUsing: 0 } })
            .sort({ createdAt: -1 })
            .toArray();
        res.status(200).json({ success: true, count: data.length, data });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ─── 3. GET SINGLE LEDGER ───────────
app.get('/api/ledger/:id', async (req, res) => {
    try {
        let queryId;
        try { queryId = new mongoose.Types.ObjectId(req.params.id); } catch { queryId = req.params.id; }
        const ledger = await getCollection().findOne(
            { _id: queryId },
            { projection: { BankDetails: 0, BankDetailsHistory: 0, CrossUsing: 0 } }
        );
        if (!ledger) return res.status(404).json({ success: false, message: "Ledger not found" });
        res.status(200).json({ success: true, data: ledger });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});



// ─── 6. UPDATE LEDGER BY NAME (if it already exists) 
app.post('/api/ledger/:name/update', async (req, res) => {
    try {
        const ledgerName = decodeURIComponent(req.params.name);
        const updatePayload = req.body; // may contain any fields, including `Name`
        // Find existing ledger (case‑insensitive)
        const ledger = await getCollection().findOne({ Name: { $regex: `^${ledgerName}$`, $options: 'i' } });
        if (!ledger) return res.status(404).json({ success: false, message: 'Ledger not found' });

        // If the caller wants to rename the ledger, ensure the new name is not taken
        if (updatePayload.Name) {
            const newName = String(updatePayload.Name).trim();
            const dup = await getCollection().findOne({ Name: { $regex: `^${newName}$`, $options: 'i' }, _id: { $ne: ledger._id } });
            if (dup) return res.status(409).json({ success: false, message: `Ledger name "${newName}" already exists.` });
        }

        // Build the set object, trimming strings
        const setFields = {};
        for (const [key, val] of Object.entries(updatePayload)) {
            if (typeof val === 'string') setFields[key] = val.trim();
            else setFields[key] = val;
        }
        const result = await getCollection().updateOne({ _id: ledger._id }, { $set: setFields });
        if (result.modifiedCount === 0) {
            return res.status(500).json({ success: false, message: 'No changes applied.' });
        }
        const updatedLedger = await getCollection().findOne({ _id: ledger._id });
        res.json({ success: true, message: 'Ledger updated successfully', data: updatedLedger });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});
 
app.post('/api/ledger/:name/company', async (req, res) => {
    try {
        const ledgerName = decodeURIComponent(req.params.name);
        const { companyName, guid, licenseNo } = req.body;
        if (!ledgerName) return res.status(400).json({ success: false, message: 'Ledger name missing in URL' });
        if (!companyName && !guid && !licenseNo) {
            return res.status(400).json({ success: false, message: 'At least one company field must be provided' });
        }
        // Find ledger (case‑insensitive)
        const ledger = await getCollection().findOne({ Name: { $regex: `^${ledgerName}$`, $options: 'i' } });
        if (!ledger) return res.status(404).json({ success: false, message: 'Ledger not found' });
        const updateFields = {};
        if (companyName) updateFields.companyName = String(companyName).trim();
        if (guid) updateFields.guid = String(guid).trim();
        if (licenseNo) updateFields.licenseNo = String(licenseNo).trim();
        const result = await getCollection().updateOne({ _id: ledger._id }, { $set: updateFields });
        if (result.modifiedCount === 0) {
            return res.status(500).json({ success: false, message: 'Failed to update ledger' });
        }
        res.json({ success: true, message: 'Company info updated for ledger', data: { ...ledger, ...updateFields } });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

app.put('/api/ledger/:id', async (req, res) => {
    try {
        let queryId;
        try { queryId = new mongoose.Types.ObjectId(req.params.id); } catch { queryId = req.params.id; }

        const { Name, Parent, Address1, Address2, Address3, Address4, Address5,
            State, Country, Pincode, ProvideBankDetails, BankDetails,
            PanItNo, RegistrationType, GstUIn, isActive } = req.body;

        if (!Name || !Name.trim())
            return res.status(400).json({ success: false, message: "Ledger Name is required" });

        // Duplicate check excluding self
        const allDocs2 = await getCollection().find({}, { projection: { _id: 1, Name: 1 } }).toArray();
        const nameLower2 = Name.trim().toLowerCase();
        const dupOther = allDocs2.find(d => d.Name && d.Name.trim().toLowerCase() === nameLower2 && String(d._id) !== String(queryId));
        if (dupOther)
            return res.status(409).json({ success: false, message: `Ledger "${Name.trim()}" already exists. Duplicate not allowed.` });

        const { isBankProvided, bankFields } = buildBankFields(ProvideBankDetails, BankDetails, req.body);

        const latestComp = await mongoose.connection.collection("tally_companies")
            .findOne({}, { sort: { updatedAt: -1, createdAt: -1 } });

        const companyName = req.body?.companyName !== undefined
            ? String(req.body.companyName).trim()
            : (latestComp?.companyName || "");
        const guid = req.body?.guid !== undefined
            ? String(req.body.guid).trim()
            : (latestComp?.guid || "");
        const licenseNo = req.body?.licenseNo !== undefined
            ? String(req.body.licenseNo).trim()
            : (latestComp?.licenseNo || "");

        const updateData = {
            Name: Name.trim(),
            companyName,
            guid,
            licenseNo,
            Parent: Parent ? Parent.trim() : "Sundry Debtors",
            Address1: Address1 ? Address1.trim() : "",
            Address2: Address2 ? Address2.trim() : "",
            Address3: Address3 ? Address3.trim() : "",
            Address4: Address4 ? Address4.trim() : "",
            Address5: Address5 ? Address5.trim() : "",
            State: State ? State.trim() : "",
            Country: Country ? Country.trim() : "India",
            Pincode: Pincode ? Pincode.trim() : "",
            ProvideBankDetails: isBankProvided ? "Yes" : "No",
            ...bankFields,
            PanItNo: PanItNo ? PanItNo.trim().toUpperCase() : "",
            RegistrationType: RegistrationType ? RegistrationType.trim() : "Regular",
            GstUIn: GstUIn ? GstUIn.trim().toUpperCase() : "",
            isActive: (isActive === false || isActive === 'false') ? false : true,
            updatedAt: new Date()
        };

        const result = await getCollection().findOneAndUpdate(
            { _id: queryId },
            {
                $set: updateData,
                $unset: {
                    BankDetails: "",
                    BankDetailsHistory: "",
                    CrossUsing: ""
                }
            },
            { returnDocument: 'after' }
        );
        const updatedDoc = result && result.value !== undefined ? result.value : result;
        if (!updatedDoc) return res.status(404).json({ success: false, message: "Ledger not found" });

        console.log("Updated:", updateData.Name);
        res.status(200).json({ success: true, message: "Ledger updated successfully", data: updatedDoc });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ─── 5. DELETE LEDGER ───────────────
app.delete('/api/ledger/:id', async (req, res) => {
    try {
        const rawId = req.params.id;
        let result = { deletedCount: 0 };

        if (mongoose.Types.ObjectId.isValid(rawId)) {
            result = await getCollection().deleteOne({ _id: new mongoose.Types.ObjectId(rawId) });
        }
        if (result.deletedCount === 0) {
            result = await getCollection().deleteOne({ _id: rawId });
        }

        if (result.deletedCount === 0) {
            return res.status(404).json({ success: false, message: "Ledger not found" });
        }

        console.log("Deleted ledger ID:", rawId);
        res.status(200).json({ success: true, message: "Ledger deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ─── 6. COMPANY API (POST & GET companyName, guid, licenseNo) ─────────────
const handleCompanyPost = async (req, res) => {
    try {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) { }
        }
        console.log(">>> [HIT] POST /api/company payload:", JSON.stringify(body), "query:", req.query);

        // Support { CmpDetails: [ { CompanyName, Guid, licenseNo, ledgerName } ] } // also accepts single object or flat fields
        // Parse the incoming payload into a uniform `cmp` object (or array of entries)
        let cmp = {};
        if (Array.isArray(body?.CmpDetails) && body.CmpDetails.length > 0) {
            // When an array is provided, keep the whole array for per‑ledger processing
            cmp = body.CmpDetails;
        } else if (body?.CmpDetails && typeof body.CmpDetails === 'object') {
            // Single object inside CmpDetails
            cmp = [body.CmpDetails];
        } else if (Array.isArray(body) && body.length > 0) {
            cmp = body;
        } else if (body && typeof body === 'object') {
            cmp = [body];
        }

        // If any entry carries a `ledgerName`, treat this as a per‑ledger update request
        const hasLedgerName = Array.isArray(cmp) && cmp.some(e => e?.ledgerName);
        if (hasLedgerName) {
            const updated = [];
            for (const entry of cmp) {
                const { ledgerName, CompanyName, Guid, licenseNo } = entry;
                if (!ledgerName) {
                    return res.status(400).json({ success: false, message: 'ledgerName missing' });
                }
                const ledger = await getCollection().findOne({ Name: { $regex: `^${ledgerName}$`, $options: 'i' } });
                if (!ledger) {
                    // Ledger does not exist – create it with the supplied company info
                    const now = new Date();
                    const newLedger = {
                        Name: ledgerName,
                        Parent: "Sundry Debtors",
                        ProvideBankDetails: "No",
                        isActive: true,
                        createdAt: now,
                        updatedAt: now,
                        // Company fields (if provided)
                        companyName: CompanyName ? String(CompanyName).trim() : "",
                        guid: Guid ? String(Guid).trim() : "",
                        licenseNo: licenseNo ? String(licenseNo).trim() : ""
                    };
                    const insertRes = await getCollection().insertOne(newLedger);
                    const createdLedger = await getCollection().findOne({ _id: insertRes.insertedId });
                    updated.push(createdLedger);
                    continue; // move to next entry (or finish loop)
                }
                const update = {};
                if (CompanyName) update.companyName = String(CompanyName).trim();
                if (Guid)        update.guid        = String(Guid).trim();
                if (licenseNo)   update.licenseNo   = String(licenseNo).trim();
                if (Object.keys(update).length === 0) {
                    return res.status(400).json({ success: false, message: 'No fields to update' });
                }
                const resUpd = await getCollection().updateOne({ _id: ledger._id }, { $set: update });
                // If the update didn't actually modify any fields (e.g., values were unchanged), treat it as a success
                if (resUpd.modifiedCount === 0 && resUpd.matchedCount > 0) {
                    // No change needed, but ledger exists and request was valid
                    const unchangedLedger = await getCollection().findOne({ _id: ledger._id });
                    updated.push(unchangedLedger);
                    continue;
                }
                if (resUpd.modifiedCount === 0) {
                    return res.status(500).json({ success: false, message: 'Update failed' });
                }
                const updatedLedger = await getCollection().findOne({ _id: ledger._id });
                updated.push(updatedLedger);
            }
            // All requested ledgers updated successfully
            if (updated.length === 1) {
                return res.json({ success: true, message: 'Ledger updated successfully', data: updated[0] });
            }
            return res.json({ success: true, message: 'Ledgers updated successfully', data: updated });
        }

        // ----- No ledgerName supplied → treat as global company info upsert -----
        const companyName = String(
            cmp?.[0]?.CompanyName ?? cmp?.[0]?.companyName ??
            body?.CompanyName ?? body?.companyName ??
            req.query?.CompanyName ?? req.query?.companyName ?? ""
        ).trim();

        const guid = String(
            cmp?.[0]?.Guid ?? cmp?.[0]?.guid ?? cmp?.[0]?.GUID ??
            body?.Guid ?? body?.guid ?? body?.GUID ??
            req.query?.Guid ?? req.query?.guid ?? req.query?.GUID ?? ""
        ).trim();

        const licenseNo = String(
            cmp?.[0]?.licenseNo ?? cmp?.[0]?.LicenseNo ?? cmp?.[0]?.licenseno ??
            body?.licenseNo ?? body?.LicenseNo ??
            req.query?.licenseNo ?? req.query?.LicenseNo ?? ""
        ).trim();

        if (!companyName && !guid) {
            return res.status(400).json({ success: false, message: "CompanyName or Guid is required" });
        }

        const now = new Date();
        const companyCol = mongoose.connection.collection("tally_companies");
        const filter = guid ? { guid } : { companyName };
        const doc = {
            companyName,
            guid,
            licenseNo,
            updatedAt: now
        };

        await companyCol.updateOne(
            filter,
            { $set: doc, $setOnInsert: { createdAt: now } },
            { upsert: true }
        );

        // Also update all existing ledgers in ledgerDB so company details show on all report rows
        const upd = await getCollection().updateMany({}, {
            $set: {
                companyName,
                guid,
                licenseNo
            }
        });
        console.log(`Company "${companyName}" saved. Updated ${upd.modifiedCount || 0} ledger(s) in ledgerDB.`);

        res.status(201).json({
            success: true,
            message: "Company details saved to MongoDB successfully",
            companyName,
            guid,
            licenseNo
        });
    } catch (error) {
        console.error("POST /api/company error:", error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

const handleCompanyGet = async (req, res) => {
    try {
        // If GET request includes query params like ?companyName=...&guid=..., save it automatically!
        if (req.query?.companyName || req.query?.guid || req.query?.CompanyName || req.query?.Guid) {
            return handleCompanyPost(req, res);
        }
        console.log(">>> [HIT] GET /api/company");
        const data = await mongoose.connection.collection("tally_companies")
            .find({})
            .sort({ updatedAt: -1, createdAt: -1 })
            .toArray();
        res.status(200).json({ success: true, count: data.length, data });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// Route matching for /api/company and /company
app.use(['/api/company', '/company'], async (req, res, next) => {
    if (req.method === 'POST' || req.query?.companyName || req.query?.guid) return handleCompanyPost(req, res);
    if (req.method === 'GET') return handleCompanyGet(req, res);
    next();
});

// ─── 8. UPDATE COMPANY INFO FOR A SPECIFIC LEDGER BY BODY ────────────────────────
app.post('/api/company/single', async (req, res) => {
    try {
        const { ledgerName, CompanyName, Guid, licenseNo } = req.body;
        if (!ledgerName) return res.status(400).json({ success: false, message: 'ledgerName required' });
        // Find ledger case‑insensitive
        const ledger = await getCollection().findOne({ Name: { $regex: `^${ledgerName}$`, $options: 'i' } });
        if (!ledger) return res.status(404).json({ success: false, message: 'Ledger not found' });
        const update = {};
        if (CompanyName) update.companyName = String(CompanyName).trim();
        if (Guid)       update.guid        = String(Guid).trim();
        if (licenseNo)  update.licenseNo   = String(licenseNo).trim();
        if (Object.keys(update).length === 0) {
            return res.status(400).json({ success: false, message: 'No company fields provided' });
        }
        const result = await getCollection().updateOne({ _id: ledger._id }, { $set: update });
        if (result.modifiedCount === 0) {
            return res.status(500).json({ success: false, message: 'Update failed' });
        }
        const updatedLedger = await getCollection().findOne({ _id: ledger._id });
        res.json({ success: true, message: 'Company info updated', data: updatedLedger });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/company', handleCompanyPost);
app.get('/api/company', handleCompanyGet);
app.get('/company', handleCompanyGet);

// 404 fallback
app.use((req, res) => {
    const urlLower = (req.originalUrl || req.url || req.path || "").toLowerCase();
    if (urlLower.includes("company")) {
        if (req.method === 'POST' || req.query?.companyName || req.query?.guid) return handleCompanyPost(req, res);
        return handleCompanyGet(req, res);
    }
    if (req.path.startsWith('/api'))
        return res.status(404).json({ success: false, message: "API endpoint not found" });
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Start Server on both 3501 and 3000
const HOST = "0.0.0.0";
const DOMAIN = "http://localhost";

connectDB().then(() => {
    const s1 = app.listen(3501, HOST, () => {
        console.log("================================");
        console.log("Node.js Server Started on PORT 3501");
        console.log(`Server URL: http://localhost:3501`);
        console.log(`Company API: http://localhost:3501/api/company`);
        console.log("================================");
    });
    s1.on('error', err => console.log('Port 3501 notice:', err.message));

    const s2 = app.listen(3000, HOST, () => {
        console.log("================================");
        console.log("Node.js Server Started on PORT 3000");
        console.log(`Server URL: http://localhost:3000`);
        console.log(`Company API: http://localhost:3000/api/company`);
        console.log("================================");
    });
    s2.on('error', err => console.log('Port 3000 notice:', err.message));
});
