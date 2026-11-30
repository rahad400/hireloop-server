import express from "express";

const router = express.Router();

export default function adminRoutes({ getAuthenticatedUser, authBaseUrl }) {
  // Ban user
  router.post("/users/:id/ban", async (req, res) => {
    try {
      const authUser = await getAuthenticatedUser(req);

      if (!authUser) {
        return res.status(401).send({
          error: "Please sign in first",
        });
      }

      if (authUser.role !== "admin") {
        return res.status(403).send({
          error: "Only admin can ban users",
        });
      }

      const userId = req.params.id;
      const banReason = req.body?.banReason || "Banned by admin";

      const response = await fetch(`${authBaseUrl}/api/auth/admin/ban-user`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: req.headers.cookie || "",
          origin: authBaseUrl,
        },
        body: JSON.stringify({
          userId,
          banReason,
        }),
      });

      const data = await response.json();

      //   console.log("Ban Better Auth response:", data);

      return res.status(response.status).send(data);
    } catch (error) {
      console.error("Ban error:", error);

      return res.status(500).send({
        error: "Failed to ban user",
      });
    }
  });

  // Unban user
  router.post("/users/:id/unban", async (req, res) => {
    try {
      const authUser = await getAuthenticatedUser(req);

      if (!authUser) {
        return res.status(401).send({
          error: "Please sign in first",
        });
      }

      if (authUser.role !== "admin") {
        return res.status(403).send({
          error: "Only admin can unban users",
        });
      }

      const userId = req.params.id;

      const response = await fetch(`${authBaseUrl}/api/auth/admin/unban-user`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: req.headers.cookie || "",
          origin: authBaseUrl,
        },
        body: JSON.stringify({
          userId,
        }),
      });

      const data = await response.json();

      //   console.log("Unban Better Auth response:", data);

      return res.status(response.status).send(data);
    } catch (error) {
      console.error("Unban error:", error);

      return res.status(500).send({
        error: "Failed to unban user",
      });
    }
  });

  // Update user role

  // Update user role
  router.post("/users/:id/role", async (req, res) => {
    try {
      const authUser = await getAuthenticatedUser(req);

      if (!authUser) {
        return res.status(401).send({
          error: "Please sign in first",
        });
      }

      if (authUser.role !== "admin") {
        return res.status(403).send({
          error: "Only admin can update user role",
        });
      }

      const userId = req.params.id;
      const role = req.body?.role;

      if (!["candidate", "employer"].includes(role)) {
        return res.status(400).send({
          error: "Invalid role",
        });
      }

      const response = await fetch(`${authBaseUrl}/api/auth/admin/set-role`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: req.headers.cookie || "",
          origin: authBaseUrl,
        },
        body: JSON.stringify({
          userId,
          role,
        }),
      });

      const data = await response.json();

      return res.status(response.status).send(data);
    } catch (error) {
      console.error("Role update error:", error);

      return res.status(500).send({
        error: "Failed to update user role",
      });
    }
  });

  return router;
}
