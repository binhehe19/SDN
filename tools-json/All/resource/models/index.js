const mongoose = require("mongoose");

const Class = require("./classes.model");
const Attendance = require("./attendances.model");
const Student = require("./students.model");
const Subject = require("./subjects.model");

const db = {};

db.Class = Class;
db.Attendance = Attendance;
db.Student = Student;
db.Subject = Subject;

module.exports = db;
