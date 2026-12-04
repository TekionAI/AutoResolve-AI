const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const mongoose = require("mongoose");
const Dealership = require("../models/Dealership");
const Technician = require("../models/Technician");
const { normalizeSkills } = require("../utils/skills");
const crypto = require("crypto");
const { sendVerificationEmail } = require("../services/emailService");
const RevokedToken = require("../models/RevokedToken");
const {
  signSession,
  setSessionCookie,
  clearSessionCookie,
  tokenFromRequest,
  wantsBearerToken,
  signSocketTicket,
  SOCKET_TICKET_SECONDS,
} = require("../utils/authSession");

// What the browser may know about the logged-in user (never the token)
const publicUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  dealership: user.dealership,
  technician: user.technician || null,
});

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Raw token goes in the email; only its hash is stored
const createVerificationToken = () => {
  const token = crypto.randomBytes(32).toString("hex");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  return { token, hash, expires: new Date(Date.now() + VERIFICATION_TTL_MS) };
};

const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

const createUserWithLinkedTechnician = async ({
  name,
  email,
  password,
  role,
  dealership,
  isActive = true,
  skills = [],
  emailVerified = true,
  emailVerificationToken = null,
  emailVerificationExpires = null,
}) => {
  let technicianRecord = null;

  if (role === "Technician") {
    const employeeId = `TECH-${new mongoose.Types.ObjectId()
      .toString()
      .slice(-8)
      .toUpperCase()}`;

    technicianRecord = await Technician.create({
      employeeId,
      name,
      dealership,
      // Without skills the slot finder can never pick this technician.
      skills,
    });
  }

  try {
    const user = await User.create({
      name,
      email,
      password,
      role,
      dealership,
      technician: technicianRecord?._id || null,
      isActive,
      emailVerified,
      emailVerificationToken,
      emailVerificationExpires,
    });

    return user;
  } catch (error) {
    if (technicianRecord) {
      await Technician.findByIdAndDelete(technicianRecord._id);
    }

    throw error;
  }
};

// PUBLIC REGISTRATION
const register = async (req, res) => {
  try {
    const { name, email, password, role, dealership } = req.body;

    if (!name || !email || !password || !role || !dealership) {
      return res.status(400).json({
        success: false,
        message: "All fields are required",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 6 characters",
      });
    }

    const allowedRoles = ["Service Advisor", "Technician"];

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        success: false,
        message:
          "Public registration is restricted to Service Advisors and Technicians.",
      });
    }

    // Validate dealership ID
    if (!mongoose.Types.ObjectId.isValid(dealership)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dealership ID",
      });
    }

    // Only allow registration under an active dealership
    const existingDealership = await Dealership.findOne({
      _id: dealership,
      isActive: true,
    });

    if (!existingDealership) {
      return res.status(404).json({
        success: false,
        message: "Dealership not found or inactive",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const existingUser = await User.findOne({
      email: normalizedEmail,
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "User already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const verification = createVerificationToken();

    const user = await createUserWithLinkedTechnician({
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role,
      dealership,
      // #11: public sign-ups wait for a manager to approve them
      isActive: false,
      // and must confirm their email address first
      emailVerified: false,
      emailVerificationToken: verification.hash,
      emailVerificationExpires: verification.expires,
    });

    let emailSent = false;
    try {
      const result = await sendVerificationEmail({
        email: user.email,
        name: user.name,
        token: verification.token,
      });
      // "skipped" means no BREVO_API_KEY was loaded: nothing left the server
      emailSent = result.sent === true;
    } catch (emailError) {
      // The account exists; the user can ask for a new link later
      emailSent = false;
      console.error("Verification email failed:", emailError.message);
    }

    return res.status(201).json({
      success: true,
      pendingApproval: true,
      emailSent,
      message: emailSent
        ? "Account created. Check your inbox to verify your email; a manager will then approve your account."
        : "Account created, but we couldn't send the verification email. Use 'Resend link' to try again.",
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        dealership: user.dealership,
        isActive: user.isActive,
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "User already exists",
      });
    }

    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// LOGIN
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required",
      });
    }

    const user = await User.findOne({
      email: email.trim().toLowerCase(),
    }).select("+password");

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // #11: checked only after the password matches, so these messages
    // never tell a stranger which emails are registered
    if (!user.emailVerified) {
      return res.status(403).json({
        success: false,
        needsEmailVerification: true,
        message:
          "Please verify your email first. Check your inbox for the link.",
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        pendingApproval: true,
        message:
          "Your account is waiting for manager approval. Please try again later.",
      });
    }

    // Verify that the user's dealership exists and is active
    const activeDealership = await Dealership.findOne({
      _id: user.dealership,
      isActive: true,
    });

    if (!activeDealership) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // #38: browsers get the token only as an httpOnly cookie; API clients
    // that send "X-Auth-Mode: bearer" also get it in the body.
    const token = signSession(user);
    setSessionCookie(res, token);

    return res.status(200).json({
      success: true,
      message: "Login successful",
      ...(wantsBearerToken(req) ? { token } : {}),
      data: publicUser(user),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// #38: WHO AM I (restores the session after a page reload)
const me = async (req, res) =>
  res.status(200).json({ success: true, data: publicUser(req.user) });

// #38: LOG OUT THIS SESSION
// Works even with an expired or broken token, so the cookie always clears.
const logout = async (req, res) => {
  try {
    const { token } = tokenFromRequest(req);
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded.jti && decoded.exp) {
          await RevokedToken.updateOne(
            { jti: decoded.jti },
            {
              $setOnInsert: {
                jti: decoded.jti,
                user: decoded.id || null,
                expiresAt: new Date(decoded.exp * 1000),
              },
            },
            { upsert: true }
          );
        }
      } catch {
        // invalid or expired token: nothing left to revoke
      }
    }
    clearSessionCookie(res);
    return res.status(200).json({ success: true, message: "Logged out" });
  } catch (error) {
    clearSessionCookie(res);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// #38: LOG OUT EVERYWHERE (every device, every older token)
const logoutAll = async (req, res) => {
  try {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
    clearSessionCookie(res);
    return res.status(200).json({
      success: true,
      message: "Logged out on every device",
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// #38: SHORT-LIVED TICKET FOR THE LIVE-UPDATES SOCKET
const socketTicket = async (req, res) =>
  res.status(200).json({
    success: true,
    data: {
      ticket: signSocketTicket(req.user),
      expiresInSeconds: SOCKET_TICKET_SECONDS,
    },
  });

// MANAGER: GET USERS FROM OWN DEALERSHIP
const getUsers = async (req, res) => {
  try {
    const users = await User.find({
      dealership: req.user.dealership,
    })
      .select("-password")
      .populate("dealership", "name dealershipCode location")
      .populate("technician", "employeeId skills availabilityStatus")
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: users.length,
      data: users,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// MANAGER: CREATE USER IN OWN DEALERSHIP
const createManagedUser = async (req, res) => {
  try {
    const { name, email, password, role, dealership } = req.body;

    if (!name || !email || !password || !role || !dealership) {
      return res.status(400).json({
        success: false,
        message: "All fields are required.",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 6 characters.",
      });
    }

    const allowedRoles = [
      "Manager",
      "Service Advisor",
      "Technician",
      "Receiver",
    ];

    if (!allowedRoles.includes(role)) {
      return res.status(400).json({
        success: false,
        message: "Invalid user role.",
      });
    }

    // Validate dealership ID
    if (!mongoose.Types.ObjectId.isValid(dealership)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dealership ID.",
      });
    }

    // Restrict managers to their own dealership
    if (String(dealership) !== String(req.user.dealership)) {
      return res.status(403).json({
        success: false,
        message: "You can only create users for your own dealership.",
      });
    }

    // Confirm dealership exists and is active
    const dealershipExists = await Dealership.findOne({
      _id: dealership,
      isActive: true,
    });

    if (!dealershipExists) {
      return res.status(404).json({
        success: false,
        message: "Dealership not found or inactive.",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const existingUser = await User.findOne({
      email: normalizedEmail,
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "A user with this email already exists.",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const skills =
      role === "Technician" ? normalizeSkills(req.body.skills) : [];

    const user = await createUserWithLinkedTechnician({
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role,
      dealership,
      skills,
    });

    const createdUser = await User.findById(user._id)
      .select("-password")
      .populate("dealership", "name dealershipCode location");

    return res.status(201).json({
      success: true,
      message: "User created successfully.",
      data: createdUser,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A user with this email already exists.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
};

// PUBLIC: ACTIVE DEALERSHIPS FOR THE SIGN-UP FORM
// Returns only what the dropdown needs: no addresses, contacts or settings
const getPublicDealerships = async (req, res) => {
  try {
    const dealerships = await Dealership.find({ isActive: true })
      .select("name dealershipCode")
      .sort({ name: 1 });

    return res.status(200).json({
      success: true,
      count: dealerships.length,
      data: dealerships,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to load dealerships.",
    });
  }
};

// PUBLIC: CONFIRM AN EMAIL ADDRESS FROM THE LINK
const verifyEmail = async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({
        success: false,
        message: "Verification link is invalid.",
      });
    }

    const user = await User.findOne({
      emailVerificationToken: hashToken(token),
      emailVerificationExpires: { $gt: new Date() },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message:
          "This link is invalid or has expired. Request a new one below.",
      });
    }

    user.emailVerified = true;
    user.emailVerificationToken = null;
    user.emailVerificationExpires = null;
    await user.save();

    return res.status(200).json({
      success: true,
      message: user.isActive
        ? "Email verified. You can sign in now."
        : "Email verified. Your manager will approve your account soon.",
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to verify email. Please try again.",
    });
  }
};

// PUBLIC: SEND A NEW VERIFICATION LINK
// Always answers the same way, so it can't be used to find registered emails
const resendVerification = async (req, res) => {
  const genericReply = {
    success: true,
    message:
      "If that email has an unverified account, a new link is on its way.",
  };

  try {
    const { email } = req.body;

    if (!email || typeof email !== "string") {
      return res.status(400).json({
        success: false,
        message: "Email is required.",
      });
    }

    const user = await User.findOne({ email: email.trim().toLowerCase() });

    if (!user || user.emailVerified) {
      return res.status(200).json(genericReply);
    }

    const verification = createVerificationToken();
    user.emailVerificationToken = verification.hash;
    user.emailVerificationExpires = verification.expires;
    await user.save();

    try {
      await sendVerificationEmail({
        email: user.email,
        name: user.name,
        token: verification.token,
      });
    } catch (emailError) {
      console.error("Verification email failed:", emailError.message);
    }

    return res.status(200).json(genericReply);
  } catch (error) {
    return res.status(200).json(genericReply);
  }
};

// #11 helper: find a user in the manager's own dealership
const findUserInOwnDealership = async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id)) {
    res.status(400).json({
      success: false,
      message: "Invalid user ID.",
    });
    return null;
  }

  const user = await User.findOne({
    _id: id,
    dealership: req.user.dealership,
  });

  if (!user) {
    res.status(404).json({
      success: false,
      message: "User not found in your dealership.",
    });
    return null;
  }

  return user;
};

// MANAGER: APPROVE A PENDING SIGN-UP (#11)
const approveUser = async (req, res) => {
  try {
    const user = await findUserInOwnDealership(req, res);
    if (!user) return;

    if (user.isActive) {
      return res.status(400).json({
        success: false,
        message: "This user is already active.",
      });
    }

    if (!user.emailVerified) {
      return res.status(400).json({
        success: false,
        message: "This user hasn't verified their email yet.",
      });
    }

    user.isActive = true;
    await user.save();

    const approvedUser = await User.findById(user._id)
      .select("-password")
      .populate("dealership", "name dealershipCode location");

    return res.status(200).json({
      success: true,
      message: "User approved.",
      data: approvedUser,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// MANAGER: REJECT A PENDING SIGN-UP (#11)
const rejectUser = async (req, res) => {
  try {
    const user = await findUserInOwnDealership(req, res);
    if (!user) return;

    if (user.isActive) {
      return res.status(400).json({
        success: false,
        message: "Only pending sign-ups can be rejected.",
      });
    }

    if (user.technician) {
      await Technician.findByIdAndDelete(user.technician);
    }

    await User.findByIdAndDelete(user._id);

    return res.status(200).json({
      success: true,
      message: "Sign-up rejected and removed.",
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = {
  register,
  login,
  getUsers,
  createManagedUser,
  approveUser,
  rejectUser,
  getPublicDealerships,
  verifyEmail,
  resendVerification,
  me,
  logout,
  logoutAll,
  socketTicket,
};