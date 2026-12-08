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

// Helper: escape regex special characters for safe exact/partial search
function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Helper: find an existing ledger by (guid + Name); never overwrite a record belonging to a different guid
async function findLedgerByNameAndGuid(ledgerName, guid = "") {
    const trimmedName = String(ledgerName || "").trim();
    const trimmedGuid = String(guid || "").trim();
    if (!trimmedName) return null;

    const nameRx = { $regex: `^${escapeRegex(trimmedName)}$`, $options: 'i' };
    if (trimmedGuid) {
        const guidRx = { $regex: `^${escapeRegex(trimmedGuid)}$`, $options: 'i' };
        const exactMatch = await getCollection().findOne({ Name: nameRx, guid: guidRx }, { sort: { createdAt: -1 } });
        if (exactMatch) return exactMatch;

        // Only reuse an unassigned record (empty guid); different guid must create its own row
        return getCollection().findOne(
            { Name: nameRx, $or: [{ guid: "" }, { guid: null }, { guid: { $exists: false } }] },
            { sort: { createdAt: -1 } }
        );
    }
    return getCollection().findOne({ Name: nameRx }, { sort: { createdAt: -1 } });
}

const LEDGER_SCHEMA_DEFAULTS = {
    Parent: "Sundry Debtors",
    Address1: "",
    Address2: "",
    Address3: "",
    Address4: "",
    Address5: "",
    State: "",
    Country: "India",
    Pincode: "",
    ProvideBankDetails: "No",
    TransactionType: "",
    AccountNo: "",
    IfscCode: "",
    BankName: "",
    UpiId: "",
    PanItNo: "",
    RegistrationType: "Regular",
    GstUIn: "",
    isActive: true
};

// Helper: ensure every returned ledger object always includes all standard fields (Address1..5, State, GST, PAN, Bank, etc.)
function withFullLedgerFields(doc) {
    if (!doc) return doc;
    const { BankDetails, BankDetailsHistory, CrossUsing, ...rest } = doc;
    return {
        ...LEDGER_SCHEMA_DEFAULTS,
        companyName: "",
        guid: "",
        licenseNo: "",
        ...rest
    };
}

// Helper: extract all optional ledger fields (company, address, tax, bank, active) case-insensitively
function extractOptionalLedgerFields(entry = {}) {
    // Build a normalized lookup map (lowercase, without spaces/underscores) so any casing or Tally alias works
    const normMap = {};
    for (const [k, v] of Object.entries(entry)) {
        if (v !== undefined && v !== null) {
            normMap[k.toLowerCase().replace(/[\s_]/g, '')] = v;
        }
    }
    const pick = (...keys) => {
        for (const k of keys) {
            const nk = k.toLowerCase().replace(/[\s_]/g, '');
            if (normMap[nk] !== undefined) return normMap[nk];
        }
        return undefined;
    };

    const companyName = pick('CompanyName', 'companyName');
    const guid = pick('Guid', 'guid');
    const licenseNo = pick('licenseNo', 'LicenseNo');
    const parent = pick('Parent', 'parentGroup', 'group');
    const rawAddr = pick('Address', 'addressList');
    const addrArray = Array.isArray(rawAddr) ? rawAddr : null;
    const addr1 = pick('Address1', 'addressLine1') ?? (addrArray ? addrArray[0] : (!Array.isArray(rawAddr) ? rawAddr : undefined));
    const addr2 = pick('Address2', 'addressLine2') ?? (addrArray ? addrArray[1] : undefined);
    const addr3 = pick('Address3', 'addressLine3') ?? (addrArray ? addrArray[2] : undefined);
    const addr4 = pick('Address4', 'addressLine4') ?? (addrArray ? addrArray[3] : undefined);
    const addr5 = pick('Address5', 'addressLine5') ?? (addrArray ? addrArray[4] : undefined);
    const state = pick('State', 'stateName');
    const country = pick('Country', 'countryName');
    const pincode = pick('Pincode', 'pinCode', 'postalCode');
    const pan = pick('PanItNo', 'panNo', 'pan', 'incomeTaxNumber');
    const regType = pick('RegistrationType', 'gstRegistrationType');
    const gst = pick('GstUIn', 'gstin', 'gstNo', 'partyGstin');
    const isActiveRaw = pick('isActive', 'active');

    const provideBankRaw = pick('ProvideBankDetails');
    const bankDetailsRaw = pick('BankDetails');
    const txTypeRaw = pick('TransactionType');
    const accNoRaw = pick('AccountNo', 'accountNumber', 'acNo');
    const ifscRaw = pick('IfscCode', 'ifsc', 'ifsCode');
    const bankNameRaw = pick('BankName');
    const upiRaw = pick('UpiId', 'upi');

    const hasAnyBankInput = [provideBankRaw, bankDetailsRaw, txTypeRaw, accNoRaw, ifscRaw, bankNameRaw, upiRaw]
        .some(v => v !== undefined);

    const bankResult = buildBankFields(provideBankRaw, bankDetailsRaw, {
        TransactionType: txTypeRaw,
        AccountNo: accNoRaw,
        IfscCode: ifscRaw,
        BankName: bankNameRaw,
        UpiId: upiRaw
    });

    return {
        companyName: companyName !== undefined ? String(companyName).trim() : undefined,
        guid: guid !== undefined ? String(guid).trim() : undefined,
        licenseNo: licenseNo !== undefined ? String(licenseNo).trim() : undefined,
        Parent: parent !== undefined ? String(parent).trim() : undefined,
        Address1: addr1 !== undefined ? String(addr1).trim() : undefined,
        Address2: addr2 !== undefined ? String(addr2).trim() : undefined,
        Address3: addr3 !== undefined ? String(addr3).trim() : undefined,
        Address4: addr4 !== undefined ? String(addr4).trim() : undefined,
        Address5: addr5 !== undefined ? String(addr5).trim() : undefined,
        State: state !== undefined ? String(state).trim() : undefined,
        Country: country !== undefined ? String(country).trim() : undefined,
        Pincode: pincode !== undefined ? String(pincode).trim() : undefined,
        PanItNo: pan !== undefined ? String(pan).trim().toUpperCase() : undefined,
        RegistrationType: regType !== undefined ? String(regType).trim() : undefined,
        GstUIn: gst !== undefined ? String(gst).trim().toUpperCase() : undefined,
        isActive: isActiveRaw !== undefined ? !(isActiveRaw === false || isActiveRaw === 'false') : undefined,
        hasAnyBankInput,
        isBankProvided: bankResult.isBankProvided,
        bankFields: bankResult.bankFields
    };
}

// Helper: keep only the latest row for each unique (guid/company + ledgerName) pair
function deduplicateByGuidAndName(docs = []) {
    const seenGuidAndLedger = new Set();
    return docs.filter(doc => {
        const gKey = String(doc.guid || doc.companyName || "").trim().toLowerCase();
        const nKey = String(doc.Name || "").trim().toLowerCase();
        if (!nKey) return true;
        const comboKey = `${gKey}__${nKey}`;
        if (seenGuidAndLedger.has(comboKey)) return false;
        seenGuidAndLedger.add(comboKey);
        return true;
    });
}

// Helper: upsert a single ledger from a POST /api/company or /api/company/single entry
async function upsertSingleLedgerFromEntry(entry = {}) {
    const rawName = entry?.ledgerName ?? entry?.LedgerName ?? entry?.LEDGERNAME ?? entry?.Name ?? entry?.name ?? entry?.NAME ?? "";
    const trimmedName = String(rawName).trim();
    if (!trimmedName) {
        return { errorStatus: 400, errorMessage: 'ledgerName missing' };
    }

    const fields = extractOptionalLedgerFields(entry);
    const trimmedGuid = fields.guid || "";

    // Keep tally_companies synced when company info is provided alongside ledgerName
    if (fields.companyName || trimmedGuid) {
        const compNow = new Date();
        const companyCol = mongoose.connection.collection("tally_companies");
        const compFilter = trimmedGuid ? { guid: trimmedGuid } : { companyName: fields.companyName };
        const compUpdate = { updatedAt: compNow };
        if (fields.companyName) compUpdate.companyName = fields.companyName;
        if (trimmedGuid) compUpdate.guid = trimmedGuid;
        if (fields.licenseNo !== undefined) compUpdate.licenseNo = fields.licenseNo;
        await companyCol.updateOne(
            compFilter,
            { $set: compUpdate, $setOnInsert: { createdAt: compNow } },
            { upsert: true }
        );
    }

    // Prevent duplicate (guid + ledgerName) rows: match safely with escaped regex
    const ledger = await findLedgerByNameAndGuid(trimmedName, trimmedGuid);
    if (!ledger) {
        const now = new Date();
        const newLedger = {
            Name: trimmedName,
            companyName: fields.companyName || "",
            guid: trimmedGuid,
            licenseNo: fields.licenseNo || "",
            Parent: fields.Parent || "Sundry Debtors",
            Address1: fields.Address1 || "",
            Address2: fields.Address2 || "",
            Address3: fields.Address3 || "",
            Address4: fields.Address4 || "",
            Address5: fields.Address5 || "",
            State: fields.State || "",
            Country: fields.Country || "India",
            Pincode: fields.Pincode || "",
            ProvideBankDetails: fields.isBankProvided ? "Yes" : "No",
            ...fields.bankFields,
            PanItNo: fields.PanItNo || "",
            RegistrationType: fields.RegistrationType || "Regular",
            GstUIn: fields.GstUIn || "",
            isActive: fields.isActive !== undefined ? fields.isActive : true,
            createdAt: now,
            updatedAt: now
        };
        const insertRes = await getCollection().insertOne(newLedger);
        const createdLedger = await getCollection().findOne({ _id: insertRes.insertedId });
        return { ledger: withFullLedgerFields(createdLedger) };
    }

    const update = {};
    const nonAddressKeys = [
        'companyName', 'guid', 'licenseNo', 'Parent',
        'State', 'Country', 'Pincode', 'PanItNo', 'RegistrationType', 'GstUIn', 'isActive'
    ];
    for (const key of nonAddressKeys) {
        if (fields[key] !== undefined) {
            update[key] = fields[key];
        }
    }
    const addressKeys = ['Address1', 'Address2', 'Address3', 'Address4', 'Address5'];
    const hasAnyAddressInput = addressKeys.some(k => fields[k] !== undefined);
    if (hasAnyAddressInput) {
        for (const k of addressKeys) {
            update[k] = fields[k] !== undefined ? fields[k] : "";
        }
    }
    if (fields.hasAnyBankInput) {
        update.ProvideBankDetails = fields.isBankProvided ? "Yes" : "No";
        Object.assign(update, fields.bankFields);
    }

    if (Object.keys(update).length === 0) {
        return { errorStatus: 400, errorMessage: 'No fields to update' };
    }

    for (const [k, defVal] of Object.entries(LEDGER_SCHEMA_DEFAULTS)) {
        if (ledger[k] === undefined && update[k] === undefined) {
            update[k] = defVal;
        }
    }
    update.updatedAt = new Date();

    const resUpd = await getCollection().updateOne({ _id: ledger._id }, { $set: update });
    if (resUpd.modifiedCount === 0 && resUpd.matchedCount === 0) {
        return { errorStatus: 500, errorMessage: 'Update failed' };
    }
    const updatedLedger = await getCollection().findOne({ _id: ledger._id });
    return { ledger: withFullLedgerFields(updatedLedger) };
}

// ─── 1. ADD LEDGER ──────────────────
app.post('/api/ledger', async (req, res) => {
    try {
        const { Name, Parent, Address1, Address2, Address3, Address4, Address5,
            State, Country, Pincode, ProvideBankDetails, BankDetails,
            PanItNo, RegistrationType, GstUIn, isActive } = req.body;

        if (!Name || !Name.trim())
            return res.status(400).json({ success: false, message: "Ledger Name is required" });

        // Attach company details from latest tally_companies or request body
        const latestComp = await mongoose.connection.collection("tally_companies")
            .findOne({}, { sort: { updatedAt: -1, createdAt: -1 } });

        const companyName = String(req.body?.companyName ?? latestComp?.companyName ?? "").trim();
        const guid = String(req.body?.guid ?? latestComp?.guid ?? "").trim();
        const licenseNo = String(req.body?.licenseNo ?? latestComp?.licenseNo ?? "").trim();

        // Duplicate check: allow same ledgerName across different company GUIDs, block same (guid + ledgerName)
        const trimmedName = Name.trim();
        const nameLower = trimmedName.toLowerCase();
        const guidLower = guid.toLowerCase();
        const allDocs = await getCollection().find({}, { projection: { Name: 1, guid: 1 } }).toArray();

        if (guidLower) {
            const dupGuidAndName = allDocs.find(d =>
                d.Name && d.Name.trim().toLowerCase() === nameLower &&
                String(d.guid || "").trim().toLowerCase() === guidLower
            );
            if (dupGuidAndName) {
                return res.status(409).json({
                    success: false,
                    message: `Ledger "${trimmedName}" with GUID "${guid}" already exists. Duplicate not allowed.`
                });
            }
        } else {
            const dup = allDocs.find(d => d.Name && d.Name.trim().toLowerCase() === nameLower);
            if (dup)
                return res.status(409).json({ success: false, message: `Ledger "${trimmedName}" already exists. Duplicate not allowed.` });
        }

        const { isBankProvided, bankFields } = buildBankFields(ProvideBankDetails, BankDetails, req.body);
        const now = new Date();

        const newLedger = {
            Name: trimmedName,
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

// ─── 2. GET ALL LEDGERS (with optional quick search param) ─────────────
app.get('/api/ledger', async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};

        if (search && search.trim()) {
            const rx = { $regex: escapeRegex(search.trim()), $options: 'i' };
            query = {
                $or: [
                    { Name: rx }, { companyName: rx }, { guid: rx }, { licenseNo: rx },
                    { Parent: rx }, { GstUIn: rx }, { PanItNo: rx },
                    { Address1: rx }, { Address2: rx }, { Address3: rx },
                    { Address4: rx }, { Address5: rx }, { State: rx },
                    { Pincode: rx }, { Country: rx }
                ]
            };
        }

        const rawData = await getCollection()
            .find(query, { projection: { BankDetails: 0, BankDetailsHistory: 0, CrossUsing: 0 } })
            .sort({ createdAt: -1 })
            .toArray();

        // Condition: do not repeat rows with the same (guid + ledgerName) in the next row
        const data = deduplicateByGuidAndName(rawData).map(withFullLedgerFields);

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
        // Find existing ledger (case‑insensitive, safely escaped)
        const ledger = await findLedgerByNameAndGuid(ledgerName);
        if (!ledger) return res.status(404).json({ success: false, message: 'Ledger not found' });

        // If the caller wants to rename the ledger, ensure the new name is not taken
        if (updatePayload.Name) {
            const newName = String(updatePayload.Name).trim();
            const dup = await getCollection().findOne({ Name: { $regex: `^${escapeRegex(newName)}$`, $options: 'i' }, _id: { $ne: ledger._id } });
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
        // Find ledger (case‑insensitive, safely escaped)
        const ledger = await findLedgerByNameAndGuid(ledgerName, guid);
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
        const rawId = req.params.id;
        let queryId = rawId;
        let existingDoc = null;
        if (mongoose.Types.ObjectId.isValid(rawId)) {
            queryId = new mongoose.Types.ObjectId(rawId);
            existingDoc = await getCollection().findOne({ _id: queryId });
        }
        if (!existingDoc) {
            queryId = rawId;
            existingDoc = await getCollection().findOne({ _id: rawId });
        }
        if (!existingDoc) {
            return res.status(404).json({ success: false, message: "Ledger not found" });
        }

        const { Name, Parent, Address1, Address2, Address3, Address4, Address5,
            State, Country, Pincode, ProvideBankDetails, BankDetails,
            PanItNo, RegistrationType, GstUIn, isActive } = req.body;

        if (!Name || !Name.trim())
            return res.status(400).json({ success: false, message: "Ledger Name is required" });

        const { isBankProvided, bankFields } = buildBankFields(ProvideBankDetails, BankDetails, req.body);

        const latestComp = await mongoose.connection.collection("tally_companies")
            .findOne({}, { sort: { updatedAt: -1, createdAt: -1 } });

        const companyName = req.body?.companyName !== undefined
            ? String(req.body.companyName).trim()
            : (existingDoc.companyName || latestComp?.companyName || "");
        const guid = req.body?.guid !== undefined
            ? String(req.body.guid).trim()
            : (existingDoc.guid || latestComp?.guid || "");
        const licenseNo = req.body?.licenseNo !== undefined
            ? String(req.body.licenseNo).trim()
            : (existingDoc.licenseNo || latestComp?.licenseNo || "");

        // If Name or guid is being changed, ensure the new (guid + Name) does not repeat another record
        const prevNameLower = String(existingDoc.Name || "").trim().toLowerCase();
        const prevGuidLower = String(existingDoc.guid || "").trim().toLowerCase();
        const nextNameLower = Name.trim().toLowerCase();
        const nextGuidLower = guid.toLowerCase();
        if (nextNameLower !== prevNameLower || nextGuidLower !== prevGuidLower) {
            const dupComboFilter = {
                _id: { $ne: existingDoc._id },
                Name: { $regex: `^${escapeRegex(Name.trim())}$`, $options: 'i' },
                guid: guid
                    ? { $regex: `^${escapeRegex(guid)}$`, $options: 'i' }
                    : { $in: ["", null] }
            };
            const dupCombo = await getCollection().findOne(dupComboFilter);
            if (dupCombo) {
                return res.status(409).json({
                    success: false,
                    message: `Ledger "${Name.trim()}" with GUID "${guid}" already exists. Duplicate not allowed.`
                });
            }
        }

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

        // If any entry carries a `ledgerName` (or `Name`), treat this as a per‑ledger update/upsert request
        const topBodyFields = (body && typeof body === 'object' && !Array.isArray(body)) ? { ...body } : {};
        delete topBodyFields.CmpDetails;
        const hasLedgerName = Array.isArray(cmp) && cmp.some(e =>
            e?.ledgerName || e?.LedgerName || e?.LEDGERNAME || e?.Name || e?.name || e?.NAME
        );
        if (hasLedgerName) {
            const updated = [];
            for (const entry of cmp) {
                const mergedEntry = { ...topBodyFields, ...entry };
                const resItem = await upsertSingleLedgerFromEntry(mergedEntry);
                if (resItem.errorStatus) {
                    return res.status(resItem.errorStatus).json({ success: false, message: resItem.errorMessage });
                }
                updated.push(resItem.ledger);
            }
            // All requested ledgers updated successfully
            if (updated.length === 1) {
                return res.json({ success: true, message: 'Ledger updated successfully', data: updated[0] });
            }
            return res.json({ success: true, message: 'Ledgers updated successfully', data: updated });
        }

        // ----- No ledgerName supplied → treat as global company info upsert -----
        const mergedGlobal = { ...topBodyFields, ...(cmp?.[0] && typeof cmp[0] === 'object' ? cmp[0] : {}), ...req.query };
        const globalFields = extractOptionalLedgerFields(mergedGlobal);
        const companyName = globalFields.companyName || "";
        const guid = globalFields.guid || "";
        const licenseNo = globalFields.licenseNo || "";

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

        // Also update all existing ledgers in ledgerDB with company info only (keep each ledger's own address/parent)
        const upd = await getCollection().updateMany({}, {
            $set: {
                companyName,
                guid,
                licenseNo,
                updatedAt: now
            }
        });
        console.log(`Company "${companyName}" saved. Updated ${upd.modifiedCount || 0} ledger(s) in ledgerDB.`);

        const rawLedgers = await getCollection()
            .find({}, { projection: { BankDetails: 0, BankDetailsHistory: 0, CrossUsing: 0 } })
            .sort({ createdAt: -1 })
            .toArray();
        const ledgers = deduplicateByGuidAndName(rawLedgers).map(withFullLedgerFields);

        res.status(201).json({
            success: true,
            message: "Company details saved to MongoDB successfully",
            companyName,
            guid,
            licenseNo,
            count: ledgers.length,
            data: ledgers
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
        const companies = await mongoose.connection.collection("tally_companies")
            .find({})
            .sort({ updatedAt: -1, createdAt: -1 })
            .toArray();

        const rawLedgers = await getCollection()
            .find({}, { projection: { BankDetails: 0, BankDetailsHistory: 0, CrossUsing: 0 } })
            .sort({ createdAt: -1 })
            .toArray();
        const ledgers = deduplicateByGuidAndName(rawLedgers).map(withFullLedgerFields);

        const companyMap = new Map();
        for (const c of companies) {
            const gKey = String(c.guid || "").trim().toLowerCase();
            const cKey = String(c.companyName || "").trim().toLowerCase();
            const mapKey = gKey ? `guid:${gKey}` : `name:${cKey}`;
            if (!companyMap.has(mapKey)) {
                companyMap.set(mapKey, { ...c, ledgerCount: 0, ledgers: [] });
            }
        }

        for (const l of ledgers) {
            const gKey = String(l.guid || "").trim().toLowerCase();
            const cKey = String(l.companyName || "").trim().toLowerCase();
            const mapKey = gKey ? `guid:${gKey}` : (cKey ? `name:${cKey}` : null);
            if (!mapKey) continue;

            if (!companyMap.has(mapKey)) {
                companyMap.set(mapKey, {
                    _id: l._id,
                    guid: l.guid || "",
                    companyName: l.companyName || "",
                    licenseNo: l.licenseNo || "",
                    createdAt: l.createdAt,
                    updatedAt: l.updatedAt || l.createdAt,
                    ledgerCount: 0,
                    ledgers: []
                });
            }
            const bucket = companyMap.get(mapKey);
            bucket.ledgers.push(l);
            bucket.ledgerCount = bucket.ledgers.length;
            const lTime = new Date(l.updatedAt || l.createdAt || 0).getTime();
            const bTime = new Date(bucket.updatedAt || bucket.createdAt || 0).getTime();
            if (lTime > bTime) bucket.updatedAt = l.updatedAt || l.createdAt;
        }

        const data = Array.from(companyMap.values()).sort(
            (a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0)
        );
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
        if (!req.body?.ledgerName || !String(req.body.ledgerName).trim()) {
            return res.status(400).json({ success: false, message: 'ledgerName required' });
        }
        const resItem = await upsertSingleLedgerFromEntry(req.body);
        if (resItem.errorStatus) {
            return res.status(resItem.errorStatus).json({ success: false, message: resItem.errorMessage });
        }
        res.json({ success: true, message: 'Company info updated', data: resItem.ledger });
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
    if (req.path.startsWith('/api') || req.method !== 'GET')
        return res.status(404).json({ success: false, message: "API endpoint not found. Use POST /api/company or POST /api/ledger" });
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
