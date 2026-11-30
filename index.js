import express, { application } from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import Stripe from "stripe";
import adminRoutes from "./routes/adminRoute.js";
const app = express();
const port = process.env.PORT || 8000;
// middleware
const clientOrigin = process.env.CLIENT_ORIGIN || "http://localhost:3000";
const authBaseUrl = process.env.BETTER_AUTH_URL || "http://localhost:3000";
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
app.use(express.json());
app.use(cors({ origin: clientOrigin, credentials: true }));

/** Ask the Next.js auth route who is signed in, then trust that user id. */
async function getAuthenticatedUser(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return null;

  try {
    const response = await fetch(`${authBaseUrl}/api/auth/get-session`, {
      headers: { cookie },
      cache: "no-store",
    });
    if (!response.ok) return null;

    const session = await response.json();
    return session?.user ?? null;
  } catch (error) {
    console.error("Could not verify session:", error.message);
    return null;
  }
}

const client = new MongoClient(
  `mongodb+srv://${process.env.MOMGODB_USER_ID}:${process.env.MONGODB_PASS}@cluster0.u23ovjm.mongodb.net/`,
);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const hireloopConnect = await connectToMongoDB();
const database = hireloopConnect.db("hire-client");
const user = database.collection("user");
const jobs = database.collection("jobs");
const applications = database.collection("aplication");
const saves = database.collection("save");
const payments = database.collection("payments");

// One saved job per user + job. The partial filter keeps older records
// (which have no dedupeKey) from blocking the index.
await saves.createIndex(
  { userId: 1, jobId: 1 },
  {
    name: "save_user_job_uidx",
    unique: true,
    partialFilterExpression: { dedupeKey: { $exists: true } },
  },
);

// One application per user + job. The partial filter keeps older test records
// (which have no dedupeKey) from blocking the index; every new application
// carries a dedupeKey, so new duplicates are rejected by MongoDB itself.
await applications.createIndex(
  { userId: 1, jobId: 1 },
  {
    name: "application_user_job_uidx",
    unique: true,
    partialFilterExpression: { dedupeKey: { $exists: true } },
  },
);

// user api
app.get("/user", async (req, res) => {
  const cursor = await user.find({}).toArray();
  res.send(cursor);
});

// admin: get all user

app.get("/admin/users", async (req, res) => {
  try {
    // Step 1: check sign in user
    const authUser = await getAuthenticatedUser(req);
    if (!authUser) {
     return res.status(401).send({
        error: "Please Sign In first",
      });
    }
    // Step 2: Only admin can access
    if (authUser.role !== "admin") {
     return res.status(403).send({ error: "Only Admin can view users." });
    }
    // Step 3: Get users from MongoDB
    const users = await user
      .find(
        {},
        {
          projection: {
            name: 1,
            email: 1,
            role: 1,
            image: 1,
            createdAt: 1,
            banned: 1,
            banReason: 1,
            banExpires: 1,
          },
        },
      )
      .sort({ createdAt: -1 })
      .toArray();

    // Step 4: Convert MongoDB _id to string id

    const formatedUser = users.map((user) => ({
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      image: user.image ?? "",
      createdAt: user.createdAt,
      banned: user.banned ?? false,
      banReason: user.banReason ?? null,
      banExpires: user.banExpires ?? null,
    }));

    res.status(200).send(formatedUser);
  } catch (error) {
    res.status(500).send({ error: "Failed to fatch users" });
  }
});
// employer create jobs  api
app.post("/jobs", async (req, res) => {
  // Step 1: Login user check
  const authUser = await getAuthenticatedUser(req);
  if (!authUser) {
    return res.status(401).send({ error: "Please login first" });
  }
  // Step 2: Only employer can post jobs
  if (authUser.role !== "employer") {
    return res.status(403).send({ error: "Only employer can post job" });
  }
  // Step 3: Check user premium status
  if (!ObjectId.isValid(authUser.id)) {
    return res.status(400).send({ error: "Invalid user id" });
  }
  const employer = await user.findOne({ _id: new ObjectId(authUser.id) });
  if (!employer) {
    return res.status(403).send({ error: "Employer not found" });
  }

  // Step 4: Count employer's posted jobs
  const jobCount = await jobs.countDocuments({ employerId: authUser.id });
  // Step 5: Free limit check
  if (!employer.premium && jobCount >= 5) {
    return res.status(403).send({
      error: "FREE_LIMIT_REACHED",
      message:
        "You have reached your 5 free job posting limit. Please upgrade to premium.",
      jobCount,
    });
  }
  const job = req.body;
  if (!job || typeof job !== "object" || Array.isArray(job)) {
    return res
      .status(400)
      .send({ error: "Request body must be a JSON object" });
  }
  job.employerId = authUser.id;
  const result = await jobs.insertOne(job);
  res.send(result);
});

app.get("/my-jobs", async (req, res) => {
  try {
    // Step 1: Check logged-in employer
    const authUser = await getAuthenticatedUser(req);
    if (!authUser) {
      res.status(401).send({
        error: "Pla",
      });
    }
    //  Step 2: Check User role
    if (authUser.role !== "employer") {
      res.status(403).send({ error: "Only employer can view their jobs" });
    }
    // Step 3: Find olny employer's jobs
    const result = await jobs
      .find({ employerId: authUser.id })
      .sort({ _id: -1 })
      .toArray();
    res.status(200).send(result);
    // console.log(result)
  } catch (error) {
    res.status(500).send({
      message: "Failed to fetch your jobs",
      error: error.message,
    });
  }
});

// Browse jobs API
app.get("/jobs", async (req, res) => {
  try {
    const query = {};

    const {
      search,
      type,
      category,
      status,
      location,
      company,
      frequency,
      isRemote,
    } = req.query;

    // Search by title, responsibilities, requirements
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: "i" } },
        { responsibilities: { $regex: search, $options: "i" } },
        { requirements: { $regex: search, $options: "i" } },
      ];
    }

    // Filter by job type
    if (type && type !== "all") {
      query.type = type;
    }

    // Filter by category
    if (category && category !== "all") {
      query.category = category;
    }

    // Filter by status
    if (status && status !== "all") {
      query.status = status;
    }

    // Filter by location
    if (location && location !== "all") {
      query.location = location;
    }

    // Filter by company
    if (company && company !== "all") {
      query.company = company;
    }

    // Filter by salary frequency
    if (frequency && frequency !== "all") {
      query.frequency = frequency;
    }

    // Filter by work mode ("remote" / "onsite" map to the boolean field)
    if (isRemote === "remote") {
      query.isRemote = true;
    } else if (isRemote === "onsite") {
      query.isRemote = false;
    }

    // Sort the results. `_id` is an ObjectId, so it also works as a
    // "newest first" marker even though jobs have no createdAt field.
    const sort = req.query.sort;
    let result;

    if (sort === "highest-salary") {
      // Salaries are stored as strings, so convert them to numbers first.
      result = await jobs
        .aggregate([
          { $match: query },
          {
            $addFields: {
              salaryRank: {
                $convert: {
                  input: "$maxSalary",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
            },
          },
          { $sort: { salaryRank: -1, _id: -1 } },
          { $project: { salaryRank: 0 } },
        ])
        .toArray();
    } else {
      // "oldest" is the only ascending order. "most-recent" and
      // "most-relevant" (no relevance score yet) fall back to newest first.
      const direction = sort === "oldest" ? 1 : -1;
      result = await jobs.find(query).sort({ _id: direction }).toArray();
    }

    res.status(200).send(result);
  } catch (error) {
    res.status(500).send({
      message: "Failed to fetch jobs",
      error: error.message,
    });
  }
});

// Update Details API

app.patch("/jobs/:id", async (req, res) => {
  const id = req.params.id;
  const cursor = await jobs.updateOne(
    { _id: new ObjectId(id) },
    { $set: req.body },
  );
  res.send(cursor);
});

// delete API
app.delete("/jobs/:id", async (req, res) => {
  const id = req.params.id;

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ error: "Invalid job id" });
  }

  const result = await jobs.deleteOne({ _id: new ObjectId(id) });

  if (result.deletedCount === 0) {
    return res.status(404).send({ error: "Job not found" });
  }

  res.send(result);
});

// View details page api
app.get("/job/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const query = { _id: new ObjectId(id) };
    const result = await jobs.findOne(query);
    res.send(result);
  } catch (error) {
    res.status(500).send({
      message: "Failed to fetch job details",
      error: error.message,
    });
  }
});

// aplication api
app.post("/application", async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).send({ error: "You must be signed in to apply." });
  }

  if (user.role && user.role !== "candidate") {
    return res
      .status(403)
      .send({ error: "Only candidates can apply for jobs." });
  }

  const { jobId } = req.body ?? {};
  if (typeof jobId !== "string" || !jobId.trim()) {
    return res.status(400).send({ error: "jobId is required" });
  }

  if (!ObjectId.isValid(jobId)) {
    return res.status(400).send({ error: "Invalid job id" });
  }

  // The signed-in user id is the source of truth; never trust req.body.userId.
  const userId = user.id;
  const existingApplication = await applications.findOne({ userId, jobId });
  if (existingApplication) {
    return res
      .status(409)
      .send({ error: "You have already applied for this job." });
  }

  const job = await jobs.findOne({ _id: new ObjectId(jobId) });
  if (!job) {
    return res.status(404).send({ error: "Job not found" });
  }

  const application = {
    userId,
    jobId,
    email: user.email,
    name: user.name,
    jobTitle: job.title,
    company: job.company,
    appliedAt: new Date().toISOString(),
    status: "applied",
    dedupeKey: `${userId}:${jobId}`,
  };

  try {
    const result = await applications.insertOne(application);
    res.send(result);
  } catch (error) {
    // The unique index is the final guard if two requests arrive together.
    if (error?.code === 11000) {
      return res
        .status(409)
        .send({ error: "You have already applied for this job." });
    }
    throw error;
  }
});

app.get("/application", async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).send({ error: "You must be signed in." });
  }

  const result = await applications
    .find({ userId: user.id })
    .sort({ _id: -1 })
    .toArray();
  res.send(result);
});

// Update application status
app.patch("/application/:id/status", async (req, res) => {
  try {
    // Step 1: Check logged-in user
    const authUser = await getAuthenticatedUser(req);
    if (!authUser) {
      return res.status(401).send({
        error: "You must be Sign In",
      });
    }

    // Step 2: Check employer role
    if (authUser.role !== "employer") {
      return res.status(403).send({
        error: "Only employers can update application status.",
      });
    }
    // Step 3: Validate application ID
    const id = req.params.id;
    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        error: "Invalid application ID.",
      });
    }
    // Step 4: Get new status

    const { status } = req.body;
    const allowedStatus = [
      "Applied",
      "Reviewing",
      "Interview",
      "Offered",
      "Selected",
      "Rejected",
    ];

    if (!allowedStatus.includes(status)) {
      return res.status(400).send({
        error: "Invalid application stutas",
      });
    }
    // Step 5: Find application
    const application = await applications.findOne({ _id: new ObjectId(id) });
    if (!application) {
      return res.status(404).send({
        error: "Aplication not found",
      });
    }
    // Step 6: Find the related job

    const job = await jobs.findOne({
      _id: new ObjectId(application.jobId),
    });

    if (!job) {
      return res.status(404).send({
        error: "Job not found.",
      });
    }

    // Step 7: Check job ownership
    if (job.employerId !== authUser.id) {
      return res.status(403).send({
        error: "You cannot update this application.",
      });
    }

    // Step 8: Update application status

    const result = await applications.updateOne(
      {
        _id: new ObjectId(id),
      },
      {
        $set: {
          status,
          updatedAt: new Date().toISOString(),
        },
      },
    );

    const updatedApplication = await applications.findOne({
      _id: new ObjectId(id),
    });

    return res.send(updatedApplication);
  } catch (error) {
    return res.status(500).send({
      error: "Failed to update application status.",
    });
  }
});

// count and apply limite
app.get("/application/count", async (req, res) => {
  const query = {};
  const { applicantId } = req.query;
  if (applicantId !== undefined && typeof applicantId !== "string") {
    return res.status(400).send({ error: "applicantId must be a string" });
  }
  if (applicantId) {
    query.userId = applicantId;
  }
  const count = await applications.countDocuments(query);
  res.send({ count: count });
});

// employer: show applicants for one of their own jobs
app.get("/employer/applications", async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).send({ error: "You must be signed in." });
  }
  if (user.role !== "employer") {
    return res
      .status(403)
      .send({ error: "Only employers can view applicants." });
  }

  const { jobId } = req.query;
  if (typeof jobId !== "string" || !ObjectId.isValid(jobId)) {
    return res.status(400).send({ error: "A valid jobId is required" });
  }

  const job = await jobs.findOne({ _id: new ObjectId(jobId) });
  if (!job) {
    return res.status(404).send({ error: "Job not found" });
  }
  if (job.employerId !== user.id) {
    return res.status(403).send({ error: "This job is not yours" });
  }

  const result = await applications.find({ jobId }).sort({ _id: -1 }).toArray();
  res.send(result);
});

// employer: update one applicant's status
app.patch("/employer/applications/:id", async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).send({ error: "You must be signed in." });
  }
  if (user.role !== "employer") {
    return res
      .status(403)
      .send({ error: "Only employers can update applicants." });
  }

  const { id } = req.params;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ error: "Invalid application id" });
  }

  const status = req.body?.status;
  const allowed = [
    "Applied",
    "Under Review",
    "Shortlisted",
    "Rejected",
    "Offered",
  ];
  if (!allowed.includes(status)) {
    return res.status(400).send({ error: "Invalid status" });
  }

  const application = await applications.findOne({ _id: new ObjectId(id) });
  if (!application) {
    return res.status(404).send({ error: "Application not found" });
  }

  const job = await jobs.findOne({ _id: new ObjectId(application.jobId) });
  if (!job || job.employerId !== user.id) {
    return res.status(403).send({ error: "This job is not yours" });
  }

  await applications.updateOne({ _id: new ObjectId(id) }, { $set: { status } });
  res.send({ ...application, status });
});

// save jobs API
app.post("/save", async (req, res) => {
  const { userId, jobId } = req.body ?? {};

  if (!userId || !jobId) {
    return res.status(400).send({ error: "userId and jobId are required" });
  }

  const dedupeKey = `${userId}:${jobId}`;
  const existing = await saves.findOne({
    $or: [{ userId, jobId }, { dedupeKey }],
  });

  if (existing) {
    return res.status(409).send({ error: "You have already saved this job." });
  }

  const save = { ...req.body, dedupeKey };
  const result = await saves.insertOne(save);
  res.send(result);
});

app.get("/save", async (req, res) => {
  const query = {};
  const result = await saves.find(query).toArray();
  res.send(result);
  // console.log(saves)
});

// payments API
app.post("/payments/payment-verify", async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).send({
        status: false,
        message: "Session ID is required",
      });
    }

    // Step 1: Retrieve Stripe session
    const checkoutSession = await stripe.checkout.sessions.retrieve(sessionId);

    const { status, metadata, customer_email, payment_intent, payment_status } =
      checkoutSession;

    // Step 2: Check payment status
    if (status !== "complete" || payment_status !== "paid") {
      return res.status(400).send({
        status: false,
        message: "Payment verification failed",
      });
    }

    // Step 3: Get user ID and payment purpose
    const userId = metadata?.userId;
    const purpose = metadata?.purpose || "candidate_growth";

    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(400).send({
        status: false,
        message: "Invalid user ID",
      });
    }

    // Step 4: Find user
    const existingUser = await user.findOne({
      _id: new ObjectId(userId),
    });

    if (!existingUser) {
      return res.status(404).send({
        status: false,
        message: "User not found",
      });
    }

    // Step 5: Check Employer payment purpose
    if (purpose === "employer_premium") {
      if (existingUser.role !== "employer") {
        return res.status(403).send({
          status: false,
          message: "Only employers can activate employer premium",
        });
      }
    }

    // Step 6: Check duplicate payment
    const existingPayment = await payments.findOne({ sessionId });

    if (existingPayment) {
      // Ensure premium is active even if a previous request
      // saved the payment but failed to update the user.
      await user.updateOne(
        { _id: new ObjectId(userId) },
        { $set: { premium: true } },
      );

      return res.send({
        status: true,
        message: "Payment already verified",
      });
    }

    // Step 7: Save payment information
    const payment = {
      sessionId,
      status,
      userId,
      purpose,
      payment_date: new Date(),
      customer_email,
      payment_status,
      payment_intent,
    };

    const result = await payments.insertOne(payment);

    // Step 8: Activate premium
    const updateUser = await user.updateOne(
      { _id: new ObjectId(userId) },
      {
        $set: {
          premium: true,
        },
      },
    );

    if (updateUser.matchedCount === 0) {
      return res.status(404).send({
        status: false,
        message: "User not found",
      });
    }

    return res.send({
      status: true,
      message:
        purpose === "employer_premium"
          ? "Employer premium activated successfully"
          : "Candidate premium activated successfully",
      result,
      updateUser,
    });
  } catch (error) {
    console.error("Payment verification error:", error);

    return res.status(500).send({
      status: false,
      message: "Internal server error",
    });
  }
});

app.get("/user/:id/premium", async (req, res) => {
  const id = req.params.id;
  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ error: "Invalid user id" });
  }

  const result = await user.findOne(
    { _id: new ObjectId(id) },
    { projection: { premium: 1 } },
  );
  if (!result) {
    return res.status(404).send({ error: "User not found" });
  }

  return res.send(result);
});

app.use(
  "/admin",
  adminRoutes({
    getAuthenticatedUser,
    authBaseUrl,
  }),
);
app.get("/", (req, res) => {
  res.send("hello Hireloop-Server");
});

app.listen(port, () => {
  console.log(`Hireloop-server is runing ${port}`);
});
