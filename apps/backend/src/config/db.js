import mongoose from "mongoose";
import { config } from "../config/env.js";

export async function connectMongo() {
  if (!config.mongoUri) throw new Error("MONGODB_URI is missing");
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 });
  return mongoose.connection;
}
