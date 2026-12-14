const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const classeSchema = new Schema(
  {
    className: { type: String, required: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: "Subject", required: true },
    lecturerName: { type: String, required: true },
    status: { type: String, required: true },
    enrollments: [
      {
        studentId: { type: mongoose.Schema.Types.ObjectId, ref: "Student" },
        status: { type: String },
      },
    ],
  },
  { timestamps: true },
);

const Class = mongoose.model("Class", classeSchema);

module.exports = Class;
