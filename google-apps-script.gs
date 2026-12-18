/**
 * PHARMENTIA R&D CLUB — GOOGLE SHEETS AUTO-SYNC SCRIPT
 * Deploy in Google Sheets signed into: pharmentia.aiktc@gmail.com
 *
 * Automatically creates a sheet tab titled with each Event Name
 * ("Event Assigned") and records every enrolled student under it,
 * plus maintains "All Event Registrations" and "Club Members" tabs.
 */

function sanitizeSheetTabName(title) {
  var cleaned = String(title || "General Event")
    .replace(/[\[\]\*\?\/\\:]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) cleaned = "General Event";
  return cleaned.substring(0, 95);
}

function getOrCreateEventSheet(ss, eventTitle, eventDate, eventTime, venue) {
  var tabName = sanitizeSheetTabName(eventTitle);
  var sheet = ss.getSheetByName(tabName);

  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    var bannerText = "EVENT ASSIGNED: " + (eventTitle || tabName)
      + (eventDate ? "  |  DATE: " + eventDate : "")
      + (eventTime ? " (" + eventTime + ")" : "")
      + (venue ? "  |  VENUE: " + venue : "");

    sheet.getRange(1, 1, 1, 11).merge().setValue(bannerText);
    sheet.getRange(1, 1).setFontWeight("bold").setFontSize(11).setBackground("#070d18").setFontColor("#00f0ff");

    var headers = [
      "Pass Code",
      "Timestamp",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID / Roll No",
      "Team Name",
      "Teammates",
      "Event Assigned"
    ];
    sheet.appendRow(headers);
    sheet.getRange(2, 1, 1, headers.length).setFontWeight("bold").setBackground("#00f0ff").setFontColor("#030811");
    sheet.setFrozenRows(2);
  }
  return sheet;
}

function getOrCreateMasterEventsSheet(ss) {
  var sheet = ss.getSheetByName("All Event Registrations");
  if (!sheet) {
    sheet = ss.insertSheet("All Event Registrations");
    var headers = [
      "Timestamp",
      "Event Assigned",
      "Pass Code",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID",
      "Team Name",
      "Teammates"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#00ffa3").setFontColor("#030811");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getOrCreateMembersSheet(ss) {
  var sheet = ss.getSheetByName("Club Members");
  if (!sheet) {
    sheet = ss.insertSheet("Club Members");
    var headers = [
      "Timestamp",
      "Member Code",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID",
      "Research Interest"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#00f0ff").setFontColor("#030811");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function doPost(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = JSON.parse(e.postData.contents);
    var istTime = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

    if (data.type === "event_created") {
      getOrCreateEventSheet(ss, data.eventTitle, data.eventDate, data.eventTime, data.venue);
      return ContentService.createTextOutput(JSON.stringify({ status: "tab_ready" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "event_registration") {
      var evSheet = getOrCreateEventSheet(ss, data.eventTitle, data.eventDate, data.eventTime, data.venue);
      evSheet.appendRow([
        data.passCode || "",
        istTime,
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.teamName || "",
        data.teamMembers || "",
        data.eventTitle || ""
      ]);

      var master = getOrCreateMasterEventsSheet(ss);
      master.appendRow([
        istTime,
        data.eventTitle || "",
        data.passCode || "",
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.teamName || "",
        data.teamMembers || ""
      ]);

      return ContentService.createTextOutput(JSON.stringify({ status: "event_logged" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "club_member") {
      var memSheet = getOrCreateMembersSheet(ss);
      memSheet.appendRow([
        istTime,
        data.memberCode || "",
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.specialization || ""
      ]);

      return ContentService.createTextOutput(JSON.stringify({ status: "member_logged" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ status: "ignored" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", error: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
