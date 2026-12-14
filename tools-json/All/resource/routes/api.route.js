const express = require("express");
const db = require("../models");
const jwt = require("jsonwebtoken");
const bcryptjs = require("bcryptjs");
const verifyToken = require("../middlewares/verifyToken");

const ApiRouter = express.Router();


ApiRouter.get("/customers/:customerId/orders", async (req, res, next) => {
    try {
        const { customerId } = req.params;

        const orders = await db.Order.find({ customer_id: customerId })
            .populate("items.product_id", "name")
            .exec();

        if (!orders || orders.length === 0) {
            return res.status(404).json({
                error: "No orders found for this customer"
            });
        }

        const result = orders.map(order => ({
            _id: order._id,
            order_date: order.order_date,
            status: order.status,
            items: order.items.map(item => ({
                product: item.product_id ? item.product_id.name : null,
                quantity: item.quantity,
                total: item.total
            })),
            total_amount: order.total_amount
        }));

        res.status(200).json(result);
    } catch (error) {
        res.status(500).json({
            error: {
                status: 500,
                message: error.message
            }
        });
    }
});






//register
ApiRouter.post('/register', async (req, res) => {
    try {
        const { email, password, name } = req.body;
        console.log(req.body);
        const user = await db.User.findOne({ email });
        if (user) {
            return res.status(400).send({ message: "User already exists" });
        }

        const hashedPassword = await bcryptjs.hash(password, 10);
        const newUser = new db.User({
            email,
            password: hashedPassword,
            name
        });

        await newUser.save();
        res.status(201).send({
            message: "User created successfully",
            user: newUser
        });
    } catch (error) {
        res.status(500).send({ message: error.message });
    }
});

ApiRouter.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        const user = await db.User.findOne({ email });
        if (!user) {
            return res.status(404).send({ message: "User not found" });
        }

        const isPasswordValid = await bcryptjs.compare(password, user.password);

        if (!isPasswordValid) {
            return res.status(401).send({ message: "Invalid password" });
        }

        const token = jwt.sign({ userId: user._id, role: user.role }, process.env.JWT_SECRET, {
            expiresIn: "1h"
        });

        res.status(200).send({ token });
    } catch (error) {
        res.status(500).send({ message: error.message });
    }
});

ApiRouter.get('/protected', verifyToken, async (req, res) => {
    res.status(200).json({
        message: 'This is a protected route',
        user: {
            userId: req.userId,
            role: req.role
        }

    });
});

ApiRouter.get('/users/profile', verifyToken, async (req, res) => {
    try {
        const user = await db.User.findById(req.userId).select('_id name email address phone');
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        res.status(200).json(user);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

// Question 2: GET /api/borrowRecords/user/:userId - Retrieve all borrow records associated with a specific user using userId.
ApiRouter.get("/borrowRecords/user/:userId", async (req, res, next) => {
  try {
    const { userId } = req.params;
    const data = await db.Borrowrecord.find({ userId: userId })
      .populate("books", "_id title author");
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ error: { status: 500, message: error.message } });
  }
});

// Question 2: GET /api/borrowRecords/user/:userId - Retrieve all borrow records associated with a specific user using userId.
ApiRouter.get("/borrowRecords/user/:userId", async (req, res, next) => {
  try {
    const { userId } = req.params;
    const data = await db.Borrowrecord.find({ userId: userId })
      .populate("books", "_id title author");
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ error: { status: 500, message: error.message } });
  }
});

// Question 1: GET /api/classes/:classId/students?status=enrolled - Retrieve Students by Class
ApiRouter.get("/classes/:classId/students?status=enrolled", async (req, res, next) => {
  try {
    const { classId } = req.params;
    const data = await db.Classe.find({ classId: classId });
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ error: { status: 500, message: error.message } });
  }
});

module.exports = ApiRouter;
