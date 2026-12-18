/* ==========================================================================
   PHARMENTIA R&D CLUB - BACKEND REST API SERVER
   Express.js + SQLite Database + JWT Auth + Full Student Profiles
   ========================================================================== */

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 5000;
const IS_PROD = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
const JWT_SECRET = process.env.JWT_SECRET || 'pharmentia_secret_key_2026_aiktc';

// Admin portal credentials (configure ADMIN_EMAIL & ADMIN_PASSWORD in Render Environment)
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@pharmentia.co.in').trim().toLowerCase();
const ADMIN_PASSWORD_ENV = process.env.ADMIN_PASSWORD || (IS_PROD ? '' : 'PharmentiaAdmin@2026');
const ADMIN_PASSWORD_HASH_ENV = process.env.ADMIN_PASSWORD_HASH || '';

if (!ADMIN_PASSWORD_ENV && !ADMIN_PASSWORD_HASH_ENV) {
    console.warn('⚠️ ADMIN_PASSWORD or ADMIN_PASSWORD_HASH not set. Private admin portal login will stay locked in production.');
} else if (!IS_PROD && !process.env.ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD_HASH) {
    console.warn(`🔧 DEV MODE: Local admin portal login is ${ADMIN_EMAIL} / PharmentiaAdmin@2026`);
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

// Initialize Built-in SQLite Database (Node 22.5+ / Node 24 — zero native GLIBC issues on Render)
const dbPath = path.join(__dirname, 'pharmentia.db');
const rawDb = new DatabaseSync(dbPath);
rawDb.exec('PRAGMA foreign_keys = ON;');
console.log('✅ Connected to SQLite database at pharmentia.db');

function normalizeSqlParams(params) {
    return Array.isArray(params) ? params.map(v => (v === undefined ? null : v)) : [];
}

// Lightweight callback-compatible wrapper so existing sqlite3 queries run seamlessly
const db = {
    serialize(fn) {
        if (typeof fn === 'function') fn();
    },
    run(sql, params, cb) {
        if (typeof params === 'function') { cb = params; params = []; }
        try {
            const info = rawDb.prepare(sql).run(...normalizeSqlParams(params));
            const ctx = { lastID: Number(info.lastInsertRowid || 0), changes: Number(info.changes || 0) };
            if (cb) cb.call(ctx, null);
        } catch (err) {
            if (cb) cb(err);
        }
    },
    get(sql, params, cb) {
        if (typeof params === 'function') { cb = params; params = []; }
        try {
            const row = rawDb.prepare(sql).get(...normalizeSqlParams(params));
            if (cb) cb(null, row ? { ...row } : undefined);
        } catch (err) {
            if (cb) cb(err);
        }
    },
    all(sql, params, cb) {
        if (typeof params === 'function') { cb = params; params = []; }
        try {
            const rows = rawDb.prepare(sql).all(...normalizeSqlParams(params)).map(r => ({ ...r }));
            if (cb) cb(null, rows);
        } catch (err) {
            if (cb) cb(err);
        }
    }
};

app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'pharmentia-api' });
});

// Create/Migrate Students Table
db.serialize(() => {
    db.run(`
        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fullName TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            studentId TEXT UNIQUE NOT NULL,
            yearOfStudy TEXT NOT NULL,
            specialization TEXT DEFAULT 'Pharmaceutics',
            bio TEXT DEFAULT '',
            avatar TEXT DEFAULT '',
            passwordHash TEXT NOT NULL,
            authProvider TEXT DEFAULT 'local',
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `, (err) => {
        if (err) console.error('❌ Error creating students table:', err);
        else console.log('✅ Students table ready');
    });

    // Create Applications Table for Logging Emails
    db.run(`
        CREATE TABLE IF NOT EXISTS applications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fullName TEXT NOT NULL,
            yearOfStudy TEXT NOT NULL,
            studentId TEXT NOT NULL,
            recipient TEXT DEFAULT 'pharmentia.aiktc@gmail.com',
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `, (err) => {
        if (err) console.error('❌ Error creating applications table:', err);
        else console.log('✅ Applications tracker table ready');
    });

    // Auto Migration for existing columns
    const columnsToEnsure = [
        { name: 'specialization', type: "TEXT DEFAULT 'Pharmaceutics'" },
        { name: 'bio', type: "TEXT DEFAULT ''" },
        { name: 'avatar', type: "TEXT DEFAULT ''" },
        { name: 'memberCode', type: "TEXT DEFAULT ''" },
        { name: 'phone', type: "TEXT DEFAULT ''" },
        { name: 'collegeName', type: "TEXT DEFAULT 'AIKTC School of Pharmacy'" }
    ];

    columnsToEnsure.forEach(col => {
        db.run(`ALTER TABLE students ADD COLUMN ${col.name} ${col.type}`, () => {
            // Ignore error if column already exists
        });
    });

    // Events & Scheduling Table
    db.run(`
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Workshop',
            eventDate TEXT NOT NULL,
            endDate TEXT DEFAULT '',
            startTime TEXT DEFAULT '',
            endTime TEXT DEFAULT '',
            eventTime TEXT DEFAULT '',
            venue TEXT NOT NULL,
            description TEXT NOT NULL,
            guidelines TEXT DEFAULT '',
            posterUrl TEXT DEFAULT '',
            maxSeats INTEGER DEFAULT 0,
            isTeamEvent INTEGER DEFAULT 0,
            isOpen INTEGER DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'published',
            publishAt TEXT DEFAULT '',
            regOpensAt TEXT DEFAULT '',
            regClosesAt TEXT DEFAULT '',
            scheduleItems TEXT DEFAULT '[]',
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `, () => {
        const eventCols = [
            { name: 'endDate', type: "TEXT DEFAULT ''" },
            { name: 'startTime', type: "TEXT DEFAULT ''" },
            { name: 'endTime', type: "TEXT DEFAULT ''" },
            { name: 'status', type: "TEXT NOT NULL DEFAULT 'published'" },
            { name: 'publishAt', type: "TEXT DEFAULT ''" },
            { name: 'regOpensAt', type: "TEXT DEFAULT ''" },
            { name: 'regClosesAt', type: "TEXT DEFAULT ''" },
            { name: 'scheduleItems', type: "TEXT DEFAULT '[]'" }
        ];
        eventCols.forEach(c => db.run(`ALTER TABLE events ADD COLUMN ${c.name} ${c.type}`, () => {}));

        db.get("SELECT COUNT(*) AS count FROM events", (evErr, row) => {
            if (!evErr && row && row.count === 0) {
                const seedEvSql = `
                    INSERT INTO events (
                        title, category, eventDate, endDate, startTime, endTime, eventTime,
                        venue, description, guidelines, posterUrl, maxSeats, isTeamEvent,
                        isOpen, status, scheduleItems
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;
                db.run(seedEvSql, [
                    'PharmaBazz 2.0 — Intercollegiate Pitching',
                    'Competition',
                    '2027-01-24',
                    '',
                    '10:00',
                    '16:00',
                    '10:00 AM – 04:00 PM',
                    'AIKTC School of Pharmacy Auditorium, New Panvel',
                    'Present novel pharmaceutical formulations, herbal innovations, or healthcare startups before an expert academic and industry jury.',
                    'Teams of 1-3 students. Bring a 6-slide pitch deck in PDF/PPT format. Open to B.Pharm and M.Pharm students.',
                    '',
                    60,
                    1,
                    1,
                    'published',
                    JSON.stringify([
                        { time: '10:00 AM', activity: 'Registration & Desk Check-in' },
                        { time: '11:00 AM', activity: 'Round 1: Idea Pitching Before Jury' },
                        { time: '02:00 PM', activity: 'Finals & Award Felicitation' }
                    ])
                ]);
                db.run(seedEvSql, [
                    'Graphical Abstract & Scientific Writing Workshop',
                    'Workshop',
                    '2027-02-07',
                    '',
                    '11:00',
                    '14:30',
                    '11:00 AM – 02:30 PM',
                    'Computer Lab 2, AIKTC School of Pharmacy',
                    'Hands-on session on designing journal-ready graphical abstracts, PubMed literature searches, and structuring review manuscripts.',
                    'Individual participation. Bring your college ID card and a laptop if available.',
                    '',
                    45,
                    0,
                    1,
                    'published',
                    JSON.stringify([
                        { time: '11:00 AM', activity: 'PubMed & ScienceDirect Search Strategy' },
                        { time: '12:15 PM', activity: 'Live Graphical Abstract Design Lab' }
                    ])
                ]);
                console.log('✅ Seeded default Pharmentia college events');
            }
        });
    });

    // Event Enrollments Table
    db.run(`
        CREATE TABLE IF NOT EXISTS event_registrations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            eventId INTEGER NOT NULL,
            passCode TEXT UNIQUE NOT NULL,
            fullName TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            collegeName TEXT NOT NULL,
            yearOfStudy TEXT NOT NULL,
            studentId TEXT NOT NULL,
            teamName TEXT DEFAULT '',
            teamMembers TEXT DEFAULT '',
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(eventId, email),
            FOREIGN KEY (eventId) REFERENCES events(id) ON DELETE CASCADE
        )
    `);

    // Seed Sample Student Account if Database is Empty
    db.get("SELECT COUNT(*) AS count FROM students", async (err, row) => {
        if (!err && row && row.count === 0) {
            console.log('🌱 Seeding initial sample Pharmentia student accounts...');
            const samplePassword = await bcrypt.hash('pharmentia123', 10);
            
            const seedQuery = `INSERT INTO students (fullName, email, studentId, yearOfStudy, specialization, bio, passwordHash, authProvider) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
            
            db.run(seedQuery, ['Ayesha Kazi', 'ayesha.kazi@aiktc.ac.in', 'AIKTC202501', '3rd Year B.Pharm', 'Pharmaceutics & Formulation', 'Founder Champion at Pharmentia R&D Club.', samplePassword, 'local']);
            db.run(seedQuery, ['Anas Memon', 'anas.memon@aiktc.ac.in', 'AIKTC202502', '3rd Year B.Pharm', 'Pharmacology & Research', 'Founder Champion at Pharmentia R&D Club.', samplePassword, 'local']);
            db.run(seedQuery, ['Tasneem Lokhandwala', 'tasneem.l@aiktc.ac.in', 'AIKTC202503', '3rd Year B.Pharm', 'Pharmaceutical Chemistry', 'Founder Champion at Pharmentia R&D Club.', samplePassword, 'local']);
            console.log('✅ Sample student accounts seeded successfully!');
        }
    });
});

// Helper function to generate JWT Token
function generateToken(student) {
    return jwt.sign(
        { 
            id: student.id, 
            email: student.email, 
            fullName: student.fullName,
            studentId: student.studentId,
            yearOfStudy: student.yearOfStudy,
            specialization: student.specialization,
            bio: student.bio,
            avatar: student.avatar
        }, 
        JWT_SECRET, 
        { expiresIn: '7d' }
    );
}

/* ==========================================================================
   API ENDPOINTS
   ========================================================================== */

// 1. REGISTER NEW STUDENT ACCOUNT WITH FULL PROFILE
app.post('/api/auth/register', async (req, res) => {
    try {
        const { fullName, email, studentId, yearOfStudy, specialization, bio, avatar, password } = req.body;

        if (!fullName || !email || !studentId || !yearOfStudy || !password) {
            return res.status(400).json({ error: 'Please fill in all required profile fields.' });
        }

        if (password.length < 6) {
            return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
        }

        // Check if student email or ID already exists
        db.get("SELECT * FROM students WHERE email = ? OR studentId = ?", [email.toLowerCase(), studentId.toUpperCase()], async (err, existingStudent) => {
            if (err) {
                return res.status(500).json({ error: 'Database error checking student record.' });
            }

            if (existingStudent) {
                if (existingStudent.email.toLowerCase() === email.toLowerCase()) {
                    return res.status(400).json({ error: 'A student account with this email already exists.' });
                }
                return res.status(400).json({ error: 'A student account with this Roll No / Student ID already exists.' });
            }

            // Hash Password
            const passwordHash = await bcrypt.hash(password, 10);

            // Insert New Student Profile
            const insertQuery = `
                INSERT INTO students (fullName, email, studentId, yearOfStudy, specialization, bio, avatar, passwordHash, authProvider)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local')
            `;

            db.run(insertQuery, [
                fullName, 
                email.toLowerCase(), 
                studentId.toUpperCase(), 
                yearOfStudy, 
                specialization || 'Pharmaceutics', 
                bio || '', 
                avatar || '', 
                passwordHash
            ], function (insertErr) {
                if (insertErr) {
                    console.error('Insert error:', insertErr);
                    return res.status(500).json({ error: 'Failed to create student profile.' });
                }

                const newStudent = {
                    id: this.lastID,
                    fullName,
                    email: email.toLowerCase(),
                    studentId: studentId.toUpperCase(),
                    yearOfStudy,
                    specialization: specialization || 'Pharmaceutics',
                    bio: bio || '',
                    avatar: avatar || '',
                    authProvider: 'local'
                };

                const token = generateToken(newStudent);

                console.log(`🎉 Student Registered: ${fullName} (${studentId}) - ${yearOfStudy}`);

                return res.status(201).json({
                    message: 'Student Account & Membership Profile created successfully!',
                    token,
                    student: newStudent
                });
            });
        });
    } catch (error) {
        console.error('Registration server error:', error);
        return res.status(500).json({ error: 'Server internal error during registration.' });
    }
});

// 2. STUDENT LOGIN (EMAIL OR STUDENT ID)
app.post('/api/auth/login', (req, res) => {
    try {
        const { identifier, password } = req.body;

        if (!identifier || !password) {
            return res.status(400).json({ error: 'Please enter your Email / Student ID and Password.' });
        }

        const query = "SELECT * FROM students WHERE LOWER(email) = LOWER(?) OR UPPER(studentId) = UPPER(?)";

        db.get(query, [identifier, identifier], async (err, student) => {
            if (err) {
                return res.status(500).json({ error: 'Database authentication error.' });
            }

            if (!student) {
                return res.status(401).json({ error: 'Student account not found. Please create an account first.' });
            }

            // Verify Password
            const isMatch = await bcrypt.compare(password, student.passwordHash);
            if (!isMatch) {
                return res.status(401).json({ error: 'Invalid password. Please try again.' });
            }

            const studentProfile = {
                id: student.id,
                fullName: student.fullName,
                email: student.email,
                studentId: student.studentId,
                yearOfStudy: student.yearOfStudy,
                specialization: student.specialization || 'Pharmaceutics',
                bio: student.bio || '',
                avatar: student.avatar || '',
                authProvider: student.authProvider
            };

            const token = generateToken(studentProfile);

            console.log(`🔑 Student Logged In: ${student.fullName}`);

            return res.json({
                message: `Welcome back, ${student.fullName}!`,
                token,
                student: studentProfile
            });
        });
    } catch (error) {
        console.error('Login server error:', error);
        return res.status(500).json({ error: 'Server internal error during login.' });
    }
});

// 3. SOCIAL LOGIN HANDLER (GOOGLE / FACEBOOK / APPLE)
app.post('/api/auth/social', (req, res) => {
    try {
        const { provider, name, email } = req.body;

        if (!provider || !email) {
            return res.status(400).json({ error: 'Missing social authentication data.' });
        }

        const query = "SELECT * FROM students WHERE LOWER(email) = LOWER(?)";

        db.get(query, [email], async (err, existingStudent) => {
            if (err) {
                return res.status(500).json({ error: 'Database social auth error.' });
            }

            if (existingStudent) {
                const studentProfile = {
                    id: existingStudent.id,
                    fullName: existingStudent.fullName,
                    email: existingStudent.email,
                    studentId: existingStudent.studentId,
                    yearOfStudy: existingStudent.yearOfStudy,
                    specialization: existingStudent.specialization || 'Pharmaceutics',
                    bio: existingStudent.bio || '',
                    avatar: existingStudent.avatar || '',
                    authProvider: provider
                };

                const token = generateToken(studentProfile);
                return res.json({
                    message: `Welcome back, ${existingStudent.fullName}!`,
                    token,
                    student: studentProfile
                });
            } else {
                const studentId = `SOC-${Math.floor(100000 + Math.random() * 900000)}`;
                const dummyPassword = await bcrypt.hash('social_auth_pwd', 10);
                const fullName = name || email.split('@')[0];
                const yearOfStudy = 'Pharmacy Student';
                const specialization = 'Pharmacy Research';

                const insertQuery = `
                    INSERT INTO students (fullName, email, studentId, yearOfStudy, specialization, bio, avatar, passwordHash, authProvider)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                db.run(insertQuery, [fullName, email.toLowerCase(), studentId, yearOfStudy, specialization, '', '', dummyPassword, provider], function (insertErr) {
                    if (insertErr) {
                        return res.status(500).json({ error: 'Failed to create social student profile.' });
                    }

                    const newStudent = {
                        id: this.lastID,
                        fullName,
                        email: email.toLowerCase(),
                        studentId,
                        yearOfStudy,
                        specialization,
                        bio: '',
                        avatar: '',
                        authProvider: provider
                    };

                    const token = generateToken(newStudent);

                    console.log(`🌐 Social student account created via ${provider}: ${fullName}`);

                    return res.status(201).json({
                        message: `Account created via ${provider}! Welcome to Pharmentia.`,
                        token,
                        student: newStudent
                    });
                });
            }
        });
    } catch (error) {
        console.error('Social auth server error:', error);
        return res.status(500).json({ error: 'Server error handling social auth.' });
    }
});

// 4. VERIFY LOGGED-IN STUDENT (GET /api/auth/me)
app.get('/api/auth/me', (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No authorization token provided.' });
    }

    const token = authHeader.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        return res.json({ student: decoded });
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token.' });
    }
});

// 5. UPDATE STUDENT PROFILE (PUT /api/students/profile)
app.put('/api/students/profile', (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized.' });
    }

    try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, JWT_SECRET);
        const { fullName, yearOfStudy, specialization, bio, avatar } = req.body;

        const updateQuery = `
            UPDATE students 
            SET fullName = COALESCE(?, fullName),
                yearOfStudy = COALESCE(?, yearOfStudy),
                specialization = COALESCE(?, specialization),
                bio = COALESCE(?, bio),
                avatar = COALESCE(?, avatar)
            WHERE id = ?
        `;

        db.run(updateQuery, [fullName, yearOfStudy, specialization, bio, avatar, decoded.id], function(err) {
            if (err) {
                return res.status(500).json({ error: 'Failed to update student profile.' });
            }

            db.get("SELECT * FROM students WHERE id = ?", [decoded.id], (getErr, updatedStudent) => {
                if (getErr || !updatedStudent) {
                    return res.status(500).json({ error: 'Profile updated, error fetching record.' });
                }

                const studentProfile = {
                    id: updatedStudent.id,
                    fullName: updatedStudent.fullName,
                    email: updatedStudent.email,
                    studentId: updatedStudent.studentId,
                    yearOfStudy: updatedStudent.yearOfStudy,
                    specialization: updatedStudent.specialization,
                    bio: updatedStudent.bio,
                    avatar: updatedStudent.avatar,
                    authProvider: updatedStudent.authProvider
                };

                const newToken = generateToken(studentProfile);
                return res.json({ message: 'Profile updated successfully!', token: newToken, student: studentProfile });
            });
        });
    } catch (err) {
        return res.status(401).json({ error: 'Invalid authentication token.' });
    }
});

// 6. GET ALL REGISTERED PHARMENTIA MEMBERS
app.get('/api/students', (req, res) => {
    db.all("SELECT id, fullName, email, studentId, yearOfStudy, specialization, bio, avatar, authProvider, createdAt FROM students ORDER BY id DESC", [], (err, rows) => {
        if (err) {
            return res.status(500).json({ error: 'Failed to retrieve students list.' });
        }
        return res.json({ total: rows.length, students: rows });
    });
});

// 7. RECORD AND RETRIEVE MEMBERSHIP EMAIL APPLICATIONS
app.post('/api/applications', (req, res) => {
    try {
        const { name, year, studentId, recipient } = req.body;
        const insertQuery = `INSERT INTO applications (fullName, yearOfStudy, studentId, recipient) VALUES (?, ?, ?, ?)`;
        db.run(insertQuery, [name || 'Anonymous', year || 'N/A', studentId || 'N/A', recipient || 'pharmentia.aiktc@gmail.com'], function(err) {
            if (err) {
                return res.status(500).json({ error: 'Failed to record application.' });
            }
            console.log(`📩 Membership Application Logged: ${name} (${studentId}) - ${year}`);
            return res.status(201).json({ message: 'Application logged successfully', id: this.lastID });
        });
    } catch (err) {
        return res.status(500).json({ error: 'Server error logging application.' });
    }
});

app.get('/api/applications', (req, res) => {
    db.all("SELECT * FROM applications ORDER BY id DESC", [], (err, rows) => {
        if (err) {
            return res.status(500).json({ error: 'Failed to fetch applications.' });
        }
        return res.json({ total: rows.length, applications: rows });
    });
});

/* ==========================================================================
   8. COLLEGE EVENTS, ENROLLMENT, PRIVATE ADMIN PORTAL & STUDENT REGISTER
   ========================================================================== */

function dbRunAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function dbGetAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

function dbAllAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

const adminLoginAttempts = new Map();
function checkAdminRateLimit(ip) {
    const now = Date.now();
    const entry = adminLoginAttempts.get(ip);
    if (!entry || now > entry.resetAt) {
        adminLoginAttempts.set(ip, { count: 0, resetAt: now + 15 * 60 * 1000 });
        return true;
    }
    return entry.count < 8;
}
function recordAdminFailure(ip) {
    const now = Date.now();
    const entry = adminLoginAttempts.get(ip);
    if (!entry || now > entry.resetAt) {
        adminLoginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
        entry.count += 1;
    }
}

function requireAdmin(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Admin authentication required.' });
    }
    try {
        const decoded = jwt.verify(authHeader.slice(7), JWT_SECRET);
        if (decoded.role !== 'admin') {
            return res.status(403).json({ error: 'Access denied. Admin privileges required.' });
        }
        req.admin = decoded;
        return next();
    } catch {
        return res.status(401).json({ error: 'Invalid or expired admin session.' });
    }
}

function requireStudentPortal(req, res, next) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Student login required.' });
    }
    try {
        const decoded = jwt.verify(authHeader.slice(7), JWT_SECRET);
        if (decoded.role && decoded.role !== 'student') {
            return res.status(403).json({ error: 'Student account required.' });
        }
        req.student = decoded;
        return next();
    } catch {
        return res.status(401).json({ error: 'Invalid or expired student session.' });
    }
}

function formatTime12h(hhmm) {
    if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return '';
    const [hStr, mStr] = hhmm.split(':');
    const h = Number(hStr);
    const period = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${String(h12).padStart(2, '0')}:${mStr} ${period}`;
}

function buildDisplayTime(startTime, endTime, fallbackText = '') {
    const s = formatTime12h(startTime);
    const e = formatTime12h(endTime);
    if (s && e) return `${s} – ${e}`;
    if (s) return `Starts ${s}`;
    return fallbackText;
}

function parseDateTimeMs(val) {
    if (!val) return null;
    const ts = new Date(val).getTime();
    return Number.isNaN(ts) ? null : ts;
}

function parseScheduleItems(raw) {
    if (Array.isArray(raw)) {
        return raw.map(i => ({
            time: String(i?.time || '').trim(),
            activity: String(i?.activity || '').trim()
        })).filter(i => i.time || i.activity);
    }
    try {
        const parsed = JSON.parse(raw || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function decorateEvent(row) {
    const now = Date.now();
    const publishMs = parseDateTimeMs(row.publishAt);
    const opensMs = parseDateTimeMs(row.regOpensAt);
    const closesMs = parseDateTimeMs(row.regClosesAt);
    const registeredCount = Number(row.registeredCount || 0);
    const maxSeats = Number(row.maxSeats || 0);

    let isLive = (row.status || 'published') === 'published';
    if (row.status === 'scheduled') {
        isLive = publishMs !== null && now >= publishMs;
    }

    let registrationState = 'open';
    if (!isLive || !row.isOpen) registrationState = 'closed';
    else if (opensMs !== null && now < opensMs) registrationState = 'upcoming';
    else if (closesMs !== null && now > closesMs) registrationState = 'deadline_passed';
    else if (maxSeats > 0 && registeredCount >= maxSeats) registrationState = 'full';

    return {
        ...row,
        registeredCount,
        scheduleItems: parseScheduleItems(row.scheduleItems),
        isLive,
        registrationState
    };
}

function validateEventPayload(body) {
    const title = String(body.title || '').trim();
    const category = String(body.category || 'Workshop').trim();
    const eventDate = String(body.eventDate || '').trim();
    const endDate = String(body.endDate || '').trim();
    const startTime = String(body.startTime || '').trim();
    const endTime = String(body.endTime || '').trim();
    const eventTime = buildDisplayTime(startTime, endTime, String(body.eventTime || '').trim());
    const venue = String(body.venue || '').trim();
    const description = String(body.description || '').trim();
    const guidelines = String(body.guidelines || '').trim();
    const posterUrl = String(body.posterUrl || '').trim();
    const maxSeats = Math.max(0, parseInt(body.maxSeats, 10) || 0);
    const isTeamEvent = body.isTeamEvent ? 1 : 0;
    const isOpen = body.isOpen === false || body.isOpen === 0 ? 0 : 1;

    const allowed = new Set(['published', 'scheduled', 'draft']);
    const status = allowed.has(body.status) ? body.status : 'published';
    const publishAt = status === 'scheduled' ? String(body.publishAt || '').trim() : '';
    const regOpensAt = String(body.regOpensAt || '').trim();
    const regClosesAt = String(body.regClosesAt || '').trim();
    const scheduleItems = JSON.stringify(parseScheduleItems(body.scheduleItems));

    if (!title || !eventDate || !venue || !description) {
        return { error: 'Event name, date, venue, and description are required.' };
    }
    if (endDate && endDate < eventDate) {
        return { error: 'Event end date cannot be earlier than start date.' };
    }
    if (status === 'scheduled' && !publishAt) {
        return { error: 'Please select a scheduled go-live date & time.' };
    }
    if (regOpensAt && regClosesAt && new Date(regClosesAt) <= new Date(regOpensAt)) {
        return { error: 'Registration deadline must be after the registration open time.' };
    }

    return {
        data: {
            title, category, eventDate, endDate, startTime, endTime, eventTime,
            venue, description, guidelines, posterUrl, maxSeats, isTeamEvent,
            isOpen, status, publishAt, regOpensAt, regClosesAt, scheduleItems
        }
    };
}

function csvCell(value) {
    let str = String(value == null ? '' : value);
    if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
    return `"${str.replace(/"/g, '""')}"`;
}

function escapeMailHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Confirmation Auto-Reply Mailer (Gmail SMTP via Render env vars: SMTP_USER + SMTP_PASS)
const SMTP_USER = (process.env.SMTP_USER || 'pharmentia.aiktc@gmail.com').trim();
const SMTP_PASS = (process.env.SMTP_PASS || '').trim();
const SITE_PUBLIC_URL = (process.env.SITE_PUBLIC_URL || 'https://httpspharmentia.co.in').replace(/\/$/, '');

const mailTransporter = SMTP_PASS
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: SMTP_USER, pass: SMTP_PASS }
    })
    : null;

if (!mailTransporter) {
    console.warn('ℹ️ SMTP_PASS not set: Confirmation auto-reply emails are disabled until SMTP_USER & SMTP_PASS (Gmail App Password) are configured.');
}

async function sendAutoReplyEmail({ to, subject, text, html }) {
    if (!mailTransporter || !to) return false;
    try {
        await mailTransporter.sendMail({
            from: `"Pharmentia R&D Club - AIKTC" <${SMTP_USER}>`,
            to,
            subject,
            text,
            html
        });
        console.log(`✉️ Confirmation auto-reply sent to ${to}`);
        return true;
    } catch (err) {
        console.error('⚠️ Auto-reply email error:', err.message);
        return false;
    }
}

function sendClubWelcomeAutoReply(student) {
    const portalUrl = `${SITE_PUBLIC_URL}/student-register.html?mode=login`;
    const eventsUrl = `${SITE_PUBLIC_URL}/index.html#events`;
    const subject = `Welcome to Pharmentia R&D Club! Membership Confirmed (${student.memberCode})`;
    const text = [
        `Dear ${student.fullName},`,
        '',
        'Your registration as a student member of Pharmentia R&D Club (AIKTC School of Pharmacy) is officially confirmed!',
        '',
        `Member Code: ${student.memberCode}`,
        `Student ID / Roll No: ${student.studentId}`,
        `Academic Year: ${student.yearOfStudy}`,
        `College: ${student.collegeName}`,
        `Research Interest: ${student.specialization}`,
        '',
        `View your Digital Member Card & Event Passes: ${portalUrl}`,
        `Browse Upcoming College Events: ${eventsUrl}`,
        '',
        'Where Ideas Become Innovation,',
        'Pharmentia R&D Club Committee',
        'AIKTC School of Pharmacy, New Panvel'
    ].join('\n');

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;background:#070d18;color:#f1f5f9;padding:28px;border-radius:16px;border:1px solid #00f0ff;">
        <div style="font-size:12px;letter-spacing:2px;color:#00f0ff;font-weight:bold;">PHARMENTIA R&amp;D CLUB • AIKTC SCHOOL OF PHARMACY</div>
        <h2 style="color:#ffffff;margin:10px 0;">Club Membership Confirmed</h2>
        <p style="color:#cbd5e1;line-height:1.6;">Dear <strong>${escapeMailHtml(student.fullName)}</strong>,</p>
        <p style="color:#cbd5e1;line-height:1.6;">Thank you for registering with <strong>Pharmentia R&amp;D Club</strong>. Your student membership is now active.</p>
        <div style="background:#0d172a;padding:16px;border-radius:12px;border:1px dashed #00ffa3;margin:18px 0;">
          <div style="font-size:12px;color:#00ffa3;">OFFICIAL MEMBER CODE</div>
          <div style="font-size:20px;font-weight:bold;color:#00ffa3;letter-spacing:1px;margin:6px 0;">${escapeMailHtml(student.memberCode)}</div>
          <div style="font-size:13px;color:#cbd5e1;">Student ID: ${escapeMailHtml(student.studentId)} • ${escapeMailHtml(student.yearOfStudy)}</div>
          <div style="font-size:13px;color:#94a3b8;">${escapeMailHtml(student.collegeName)} • ${escapeMailHtml(student.specialization)}</div>
        </div>
        <p style="margin-top:18px;">
          <a href="${portalUrl}" style="display:inline-block;background:#00f0ff;color:#030811;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold;">Open Student Member Portal →</a>
        </p>
        <p style="font-size:12px;color:#94a3b8;margin-top:22px;">Where Ideas Become Innovation — Pharmentia R&amp;D Club Committee</p>
      </div>
    `;
    return sendAutoReplyEmail({ to: student.email, subject, text, html });
}

function sendEventPassAutoReply(reg) {
    const subject = `Event Enrollment Confirmed: ${reg.eventTitle} (${reg.passCode})`;
    const text = [
        `Dear ${reg.fullName},`,
        '',
        `Your enrollment for "${reg.eventTitle}" is confirmed!`,
        `Event Pass Code: ${reg.passCode}`,
        `Date: ${reg.eventDate}${reg.eventTime ? ` (${reg.eventTime})` : ''}`,
        `Venue: ${reg.venue}`,
        `Student ID: ${reg.studentId} (${reg.yearOfStudy})`,
        '',
        'Please keep this Pass Code ready for check-in at the venue.',
        '',
        'Pharmentia R&D Club Committee'
    ].join('\n');
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;background:#070d18;color:#f1f5f9;padding:28px;border-radius:16px;border:1px solid #00f0ff;">
        <div style="font-size:12px;letter-spacing:2px;color:#00f0ff;font-weight:bold;">PHARMENTIA R&amp;D CLUB • EVENT PASS</div>
        <h2 style="color:#ffffff;margin:10px 0;">${escapeMailHtml(reg.eventTitle)}</h2>
        <p style="color:#cbd5e1;">Dear <strong>${escapeMailHtml(reg.fullName)}</strong>, your seat is confirmed.</p>
        <div style="background:#0d172a;padding:16px;border-radius:12px;border:1px dashed #00ffa3;margin:18px 0;">
          <div style="font-size:12px;color:#00ffa3;">EVENT PASS CODE</div>
          <div style="font-size:20px;font-weight:bold;color:#00ffa3;letter-spacing:1px;margin:6px 0;">${escapeMailHtml(reg.passCode)}</div>
          <div style="font-size:13px;color:#cbd5e1;">Date: ${escapeMailHtml(reg.eventDate)}${reg.eventTime ? ` • ${escapeMailHtml(reg.eventTime)}` : ''}</div>
          <div style="font-size:13px;color:#94a3b8;">Venue: ${escapeMailHtml(reg.venue)}</div>
        </div>
        <p style="font-size:12px;color:#94a3b8;">Show this pass code at the registration desk on event day.</p>
      </div>
    `;
    return sendAutoReplyEmail({ to: reg.email, subject, text, html });
}

// Google Sheets Auto-Sync Webhook (set GOOGLE_SHEET_WEBHOOK_URL in Render Environment)
const GOOGLE_SHEET_WEBHOOK_URL = (process.env.GOOGLE_SHEET_WEBHOOK_URL || '').trim();

async function syncToGoogleSheet(payload) {
    if (!GOOGLE_SHEET_WEBHOOK_URL) return false;
    try {
        const res = await fetch(GOOGLE_SHEET_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(7000)
        });
        console.log(`📊 Google Sheet sync (${payload.type}): HTTP ${res.status}`);
        return res.ok;
    } catch (err) {
        console.error('⚠️ Google Sheet sync error:', err.message);
        return false;
    }
}

// Public Events Endpoints
app.get('/api/events', async (req, res) => {
    try {
        const rows = await dbAllAsync(`
            SELECT e.*, COUNT(r.id) AS registeredCount
            FROM events e
            LEFT JOIN event_registrations r ON r.eventId = e.id
            GROUP BY e.id
            ORDER BY e.isOpen DESC, e.eventDate ASC, e.id DESC
        `);
        res.json({ events: rows.map(decorateEvent).filter(ev => ev.isLive) });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load events.' });
    }
});

app.get('/api/events/:id', async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    try {
        const row = await dbGetAsync(`
            SELECT e.*, COUNT(r.id) AS registeredCount
            FROM events e
            LEFT JOIN event_registrations r ON r.eventId = e.id
            WHERE e.id = ?
            GROUP BY e.id
        `, [eventId]);
        if (!row) return res.status(404).json({ error: 'Event not found.' });
        const event = decorateEvent(row);
        if (!event.isLive) return res.status(404).json({ error: 'This event is not published yet.' });
        res.json({ event });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load event details.' });
    }
});

app.post('/api/events/:id/register', async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });

    const fullName = String(req.body.fullName || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const collegeName = String(req.body.collegeName || '').trim();
    const yearOfStudy = String(req.body.yearOfStudy || '').trim();
    const studentId = String(req.body.studentId || '').trim().toUpperCase();
    const teamName = String(req.body.teamName || '').trim();
    const teamMembers = String(req.body.teamMembers || '').trim();

    if (!fullName || !email || !phone || !collegeName || !yearOfStudy || !studentId) {
        return res.status(400).json({ error: 'Please complete all required registration fields.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    try {
        const row = await dbGetAsync(`
            SELECT e.*, COUNT(r.id) AS registeredCount
            FROM events e
            LEFT JOIN event_registrations r ON r.eventId = e.id
            WHERE e.id = ?
            GROUP BY e.id
        `, [eventId]);
        if (!row) return res.status(404).json({ error: 'Event not found.' });

        const event = decorateEvent(row);
        if (!event.isLive) return res.status(404).json({ error: 'This event is not open to the public yet.' });
        if (event.registrationState === 'upcoming') return res.status(400).json({ error: 'Registrations have not opened yet.' });
        if (event.registrationState === 'deadline_passed') return res.status(400).json({ error: 'Registration deadline has passed.' });
        if (event.registrationState === 'closed') return res.status(400).json({ error: 'Registrations are closed.' });
        if (event.registrationState === 'full') return res.status(400).json({ error: 'All seats for this event are full.' });

        const existing = await dbGetAsync(
            'SELECT passCode FROM event_registrations WHERE eventId = ? AND LOWER(email) = ?',
            [eventId, email]
        );
        if (existing) {
            return res.status(409).json({ error: `This email is already registered (Pass ID: ${existing.passCode}).` });
        }

        const seq = String(event.registeredCount + 1).padStart(3, '0');
        const rand = Math.random().toString(36).substring(2, 5).toUpperCase();
        const passCode = `PHARM-E${eventId}-${seq}-${rand}`;

        await dbRunAsync(`
            INSERT INTO event_registrations
            (eventId, passCode, fullName, email, phone, collegeName, yearOfStudy, studentId, teamName, teamMembers)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [eventId, passCode, fullName, email, phone, collegeName, yearOfStudy, studentId, teamName, teamMembers]);

        const registrationPayload = {
            passCode,
            eventTitle: event.title,
            eventDate: event.eventDate,
            eventTime: event.eventTime,
            venue: event.venue,
            fullName,
            email,
            phone,
            collegeName,
            yearOfStudy,
            studentId,
            teamName,
            teamMembers
        };
        const autoReplySent = await sendEventPassAutoReply(registrationPayload);
        syncToGoogleSheet({ type: 'event_registration', ...registrationPayload });

        res.status(201).json({
            message: 'Registration confirmed!',
            autoReplySent,
            registration: registrationPayload
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error while saving registration.' });
    }
});

// Private Admin Portal Routes
app.post('/api/admin/login', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAdminRateLimit(clientIp)) {
        return res.status(429).json({ error: 'Too many failed login attempts. Try again in 15 minutes.' });
    }
    if (!ADMIN_PASSWORD_ENV && !ADMIN_PASSWORD_HASH_ENV) {
        return res.status(503).json({ error: 'Admin login is not configured on the server.' });
    }

    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });

    const emailMatches = email === ADMIN_EMAIL;
    const passwordMatches = ADMIN_PASSWORD_HASH_ENV
        ? await bcrypt.compare(password, ADMIN_PASSWORD_HASH_ENV)
        : password === ADMIN_PASSWORD_ENV;

    if (!emailMatches || !passwordMatches) {
        recordAdminFailure(clientIp);
        return res.status(401).json({ error: 'Invalid admin credentials.' });
    }

    adminLoginAttempts.delete(clientIp);
    const token = jwt.sign({ email, role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
    res.json({ message: 'Admin authenticated.', token, admin: { email } });
});

app.get('/api/admin/me', requireAdmin, (req, res) => {
    res.json({ admin: { email: req.admin.email, role: req.admin.role } });
});

app.get('/api/admin/events', requireAdmin, async (req, res) => {
    try {
        const rows = await dbAllAsync(`
            SELECT e.*, COUNT(r.id) AS registeredCount
            FROM events e
            LEFT JOIN event_registrations r ON r.eventId = e.id
            GROUP BY e.id
            ORDER BY e.eventDate ASC, e.id DESC
        `);
        res.json({ events: rows.map(decorateEvent) });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load admin events.' });
    }
});

app.get('/api/admin/events/:id', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    try {
        const row = await dbGetAsync('SELECT * FROM events WHERE id = ?', [eventId]);
        if (!row) return res.status(404).json({ error: 'Event not found.' });
        res.json({ event: decorateEvent(row) });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load event.' });
    }
});

app.post('/api/events', requireAdmin, async (req, res) => {
    const parsed = validateEventPayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const d = parsed.data;
    try {
        const result = await dbRunAsync(`
            INSERT INTO events (
                title, category, eventDate, endDate, startTime, endTime, eventTime,
                venue, description, guidelines, posterUrl, maxSeats, isTeamEvent,
                isOpen, status, publishAt, regOpensAt, regClosesAt, scheduleItems
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            d.title, d.category, d.eventDate, d.endDate, d.startTime, d.endTime, d.eventTime,
            d.venue, d.description, d.guidelines, d.posterUrl, d.maxSeats, d.isTeamEvent,
            d.isOpen, d.status, d.publishAt, d.regOpensAt, d.regClosesAt, d.scheduleItems
        ]);
        const created = await dbGetAsync('SELECT * FROM events WHERE id = ?', [result.lastID]);
        syncToGoogleSheet({
            type: 'event_created',
            eventTitle: created.title,
            eventDate: created.eventDate,
            eventTime: created.eventTime,
            venue: created.venue
        });
        res.status(201).json({ message: 'Event saved!', event: decorateEvent(created) });
    } catch (err) {
        res.status(500).json({ error: 'Failed to create event.' });
    }
});

app.put('/api/events/:id', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    const parsed = validateEventPayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const d = parsed.data;
    try {
        const previous = await dbGetAsync('SELECT id, title FROM events WHERE id = ?', [eventId]);
        if (!previous) return res.status(404).json({ error: 'Event not found.' });

        await dbRunAsync(`
            UPDATE events SET
                title = ?, category = ?, eventDate = ?, endDate = ?, startTime = ?, endTime = ?, eventTime = ?,
                venue = ?, description = ?, guidelines = ?, posterUrl = ?, maxSeats = ?, isTeamEvent = ?,
                isOpen = ?, status = ?, publishAt = ?, regOpensAt = ?, regClosesAt = ?, scheduleItems = ?
            WHERE id = ?
        `, [
            d.title, d.category, d.eventDate, d.endDate, d.startTime, d.endTime, d.eventTime,
            d.venue, d.description, d.guidelines, d.posterUrl, d.maxSeats, d.isTeamEvent,
            d.isOpen, d.status, d.publishAt, d.regOpensAt, d.regClosesAt, d.scheduleItems,
            eventId
        ]);
        const updated = await dbGetAsync('SELECT * FROM events WHERE id = ?', [eventId]);
        syncToGoogleSheet({
            type: 'event_renamed',
            oldTitle: previous.title,
            eventTitle: updated.title,
            eventDate: updated.eventDate,
            eventTime: updated.eventTime,
            venue: updated.venue
        });
        res.json({ message: 'Event schedule updated!', event: decorateEvent(updated) });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update event.' });
    }
});

app.patch('/api/events/:id/toggle', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    try {
        const event = await dbGetAsync('SELECT id, isOpen FROM events WHERE id = ?', [eventId]);
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        const nextState = event.isOpen ? 0 : 1;
        await dbRunAsync('UPDATE events SET isOpen = ? WHERE id = ?', [nextState, eventId]);
        res.json({ id: eventId, isOpen: nextState });
    } catch (err) {
        res.status(500).json({ error: 'Failed to update event status.' });
    }
});

app.delete('/api/events/:id', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    try {
        const event = await dbGetAsync('SELECT id, title FROM events WHERE id = ?', [eventId]);
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        await dbRunAsync('DELETE FROM event_registrations WHERE eventId = ?', [eventId]);
        await dbRunAsync('DELETE FROM events WHERE id = ?', [eventId]);
        syncToGoogleSheet({
            type: 'event_deleted',
            eventTitle: event.title
        });
        res.json({ message: 'Event deleted.' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to delete event.' });
    }
});

app.get('/api/events/:id/registrations', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).json({ error: 'Invalid event ID.' });
    try {
        const event = await dbGetAsync('SELECT id, title FROM events WHERE id = ?', [eventId]);
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        const registrations = await dbAllAsync('SELECT * FROM event_registrations WHERE eventId = ? ORDER BY id DESC', [eventId]);
        res.json({ event, registrations });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load registrations.' });
    }
});

app.get('/api/events/:id/registrations.csv', requireAdmin, async (req, res) => {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return res.status(400).send('Invalid event ID');
    try {
        const event = await dbGetAsync('SELECT id, title FROM events WHERE id = ?', [eventId]);
        if (!event) return res.status(404).send('Event not found');
        const rows = await dbAllAsync('SELECT * FROM event_registrations WHERE eventId = ? ORDER BY id ASC', [eventId]);
        const headers = ['Pass Code', 'Full Name', 'Email', 'Phone', 'College', 'Academic Year', 'Student ID', 'Team Name', 'Team Members', 'Registered At'];
        const lines = [headers.map(csvCell).join(',')];
        rows.forEach(r => lines.push([
            r.passCode, r.fullName, r.email, r.phone, r.collegeName,
            r.yearOfStudy, r.studentId, r.teamName, r.teamMembers, r.createdAt
        ].map(csvCell).join(',')));
        const safeSlug = event.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}-registrations.csv"`);
        res.send(lines.join('\r\n'));
    } catch (err) {
        res.status(500).send('Failed to export CSV');
    }
});

// Student Registration & Portal Routes
app.post('/api/students/register', async (req, res) => {
    const fullName = String(req.body.fullName || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const collegeName = String(req.body.collegeName || 'AIKTC School of Pharmacy').trim();
    const yearOfStudy = String(req.body.yearOfStudy || '').trim();
    const studentId = String(req.body.studentId || '').trim().toUpperCase();
    const specialization = String(req.body.specialization || 'Pharmaceutics').trim();
    const password = String(req.body.password || '');

    if (!fullName || !email || !phone || !collegeName || !yearOfStudy || !studentId || !password) {
        return res.status(400).json({ error: 'Please fill in all required registration fields.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    try {
        const existing = await dbGetAsync(
            'SELECT email, studentId FROM students WHERE LOWER(email) = ? OR UPPER(studentId) = ?',
            [email, studentId]
        );
        if (existing) {
            return res.status(409).json({
                error: existing.email.toLowerCase() === email
                    ? 'An account with this email already exists. Please sign in instead.'
                    : 'An account with this Student ID / Roll No already exists.'
            });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const countRow = await dbGetAsync('SELECT COUNT(*) AS count FROM students');
        const seq = String((countRow ? countRow.count : 0) + 1).padStart(3, '0');
        const memberCode = `PHARM-MEM-${seq}`;

        const result = await dbRunAsync(`
            INSERT INTO students
            (fullName, email, studentId, yearOfStudy, specialization, bio, avatar, passwordHash, authProvider, memberCode, phone, collegeName)
            VALUES (?, ?, ?, ?, ?, '', '', ?, 'local', ?, ?, ?)
        `, [fullName, email, studentId, yearOfStudy, specialization, passwordHash, memberCode, phone, collegeName]);

        const student = {
            id: result.lastID,
            memberCode,
            fullName,
            email,
            phone,
            collegeName,
            yearOfStudy,
            studentId,
            specialization
        };
        const token = jwt.sign({ id: student.id, email, role: 'student' }, JWT_SECRET, { expiresIn: '7d' });
        const autoReplySent = await sendClubWelcomeAutoReply(student);
        syncToGoogleSheet({ type: 'club_member', ...student });
        res.status(201).json({
            message: 'Student account registered successfully!',
            autoReplySent,
            token,
            student
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error while creating student account.' });
    }
});

app.post('/api/students/login', async (req, res) => {
    const identifier = String(req.body.identifier || '').trim();
    const password = String(req.body.password || '');
    if (!identifier || !password) return res.status(400).json({ error: 'Email / Student ID and password are required.' });

    try {
        const row = await dbGetAsync(
            'SELECT * FROM students WHERE LOWER(email) = LOWER(?) OR UPPER(studentId) = UPPER(?)',
            [identifier, identifier]
        );
        if (!row) return res.status(401).json({ error: 'Student account not found. Please register first.' });

        const ok = await bcrypt.compare(password, row.passwordHash);
        if (!ok) return res.status(401).json({ error: 'Incorrect password.' });

        const memberCode = row.memberCode || `PHARM-MEM-${String(row.id).padStart(3, '0')}`;
        const student = {
            id: row.id,
            memberCode,
            fullName: row.fullName,
            email: row.email,
            phone: row.phone || '',
            collegeName: row.collegeName || 'AIKTC School of Pharmacy',
            yearOfStudy: row.yearOfStudy,
            studentId: row.studentId,
            specialization: row.specialization || 'Pharmaceutics'
        };
        const token = jwt.sign({ id: student.id, email: student.email, role: 'student' }, JWT_SECRET, { expiresIn: '7d' });
        res.json({ message: `Welcome back, ${student.fullName}!`, token, student });
    } catch (err) {
        res.status(500).json({ error: 'Server error during student login.' });
    }
});

app.get('/api/students/me', requireStudentPortal, async (req, res) => {
    try {
        const row = await dbGetAsync(
            'SELECT id, memberCode, fullName, email, phone, collegeName, yearOfStudy, studentId, specialization, createdAt FROM students WHERE id = ?',
            [req.student.id]
        );
        if (!row) return res.status(404).json({ error: 'Student record not found.' });
        row.memberCode = row.memberCode || `PHARM-MEM-${String(row.id).padStart(3, '0')}`;
        row.collegeName = row.collegeName || 'AIKTC School of Pharmacy';

        const enrollments = await dbAllAsync(`
            SELECT r.passCode, r.eventId, r.teamName, r.createdAt,
                   e.title AS eventTitle, e.eventDate, e.endDate, e.eventTime, e.venue, e.category
            FROM event_registrations r
            JOIN events e ON e.id = r.eventId
            WHERE LOWER(r.email) = LOWER(?)
            ORDER BY r.id DESC
        `, [row.email]);

        res.json({ student: row, enrollments });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load student profile.' });
    }
});

app.get('/api/admin/students', requireAdmin, async (req, res) => {
    try {
        const rows = await dbAllAsync(
            'SELECT id, memberCode, fullName, email, phone, collegeName, yearOfStudy, studentId, specialization, createdAt FROM students ORDER BY id DESC'
        );
        const students = rows.map(s => ({
            ...s,
            memberCode: s.memberCode || `PHARM-MEM-${String(s.id).padStart(3, '0')}`,
            collegeName: s.collegeName || 'AIKTC School of Pharmacy'
        }));
        res.json({ students });
    } catch (err) {
        res.status(500).json({ error: 'Failed to load registered students.' });
    }
});

// Start Server
app.listen(PORT, '0.0.0.0', () => {
    console.log(`=======================================================`);
    console.log(`🚀 Pharmentia REST API Server running on port ${PORT}`);
    console.log(`🌐 API Base URL: http://localhost:${PORT}/api/auth/login`);
    console.log(`=======================================================`);
});
